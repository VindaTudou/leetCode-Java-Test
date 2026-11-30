#!/usr/bin/env bash
# 端到端验证：编译 + 跑通 4 道题 + 用 jdb 验证断点能在原文件名上命中。
set -euo pipefail
cd "$(dirname "$0")/.."
npm run compile
node --test out/test/
