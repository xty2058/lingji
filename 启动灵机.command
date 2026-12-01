#!/bin/bash
# 双击这个文件即可启动灵机，并自动打开浏览器。窗口可以关掉，服务会继续运行。
cd "$(dirname "$0")" && scripts/start.sh && open http://127.0.0.1:5173/
