#!/bin/sh
set -eu
mkdir -p built
printf '%s\n' '<!doctype html><meta charset="utf-8"><title>编剧实验产物</title><h1>编剧工作室本机构建</h1><p>可将此 HTML 读取为下一版插件资源。任务源码与产物保留在独立目录。</p>' > built/preview.html
printf '%s\n' '本机构建完成：built/preview.html'
