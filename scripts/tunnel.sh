#!/bin/bash
# 本机测试「服饰上身」用：可灵的虚拟试穿只接受公网图片地址，这个脚本临时给本机开一个公网地址。
# 公网上只能访问临时图片 /media/<token>（1 小时失效），后台其余接口都不对外。
#
# 用法：scripts/tunnel.sh start [real|demo]   开隧道，把地址写进 apps/bff/.env 的 PUBLIC_BASE_URL，并按指定模式重启服务（默认 real）
#       scripts/tunnel.sh stop                关隧道，清空 PUBLIC_BASE_URL（需要再运行一次 start.sh 让服务读到）
#
# 每次 start 地址都会变。正式部署到服务器后不需要这个脚本，直接把 PUBLIC_BASE_URL 填成服务器域名。
cd "$(dirname "$0")/.." || exit 1
export PATH="/usr/local/bin:/opt/homebrew/bin:$PATH"
CLOUDFLARED="${CLOUDFLARED_BIN:-../tools/cloudflared-dl/cloudflared}"
ENV_FILE=apps/bff/.env
mkdir -p logs

set_public_url() {
  # 只改 PUBLIC_BASE_URL 这一行，其他配置不动
  if grep -q '^PUBLIC_BASE_URL=' "$ENV_FILE"; then
    sed -i '' "s#^PUBLIC_BASE_URL=.*#PUBLIC_BASE_URL=$1#" "$ENV_FILE"
  else
    printf '\nPUBLIC_BASE_URL=%s\n' "$1" >> "$ENV_FILE"
  fi
}

stop_tunnel() {
  pkill -f "scripts/media-proxy.cjs" 2>/dev/null
  pkill -f "cloudflared tunnel --url http://127.0.0.1:8790" 2>/dev/null
}

case "$1" in
  start)
    [ -x "$CLOUDFLARED" ] || { echo "找不到 cloudflared：$CLOUDFLARED（可用 CLOUDFLARED_BIN 指定）"; exit 1; }
    stop_tunnel
    : > logs/tunnel.log
    perl -MPOSIX -e 'fork and exit; POSIX::setsid(); open STDIN, "<", "/dev/null"; open STDOUT, ">>", "logs/media-proxy.log"; open STDERR, ">&STDOUT"; exec "node", "scripts/media-proxy.cjs"'
    perl -MPOSIX -e 'fork and exit; POSIX::setsid(); open STDIN, "<", "/dev/null"; open STDOUT, ">>", "logs/tunnel.log"; open STDERR, ">&STDOUT"; exec @ARGV' "$CLOUDFLARED" tunnel --url http://127.0.0.1:8790 --no-autoupdate --protocol http2
    printf '正在开隧道'
    URL=""
    for i in $(seq 1 60); do
      URL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' logs/tunnel.log | head -1)
      [ -n "$URL" ] && break
      printf '.'; sleep 1
    done
    [ -n "$URL" ] || { printf '\n没拿到公网地址，请查看 logs/tunnel.log\n'; stop_tunnel; exit 1; }
    set_public_url "$URL"
    printf '\n公网地址：%s（已写入 %s）\n' "$URL" "$ENV_FILE"
    scripts/start.sh "${2:-real}"
    ;;
  stop)
    stop_tunnel
    set_public_url ""
    echo "隧道已关闭，PUBLIC_BASE_URL 已清空。运行 scripts/start.sh（或 start.sh real / demo）让服务读到新配置。"
    ;;
  *)
    sed -n '2,8p' "$0"; exit 1 ;;
esac
