#!/usr/bin/env bash
# 在真实 VSCode 里跑端到端断点测试。
# 用法：bash scripts/e2e-vscode.sh [工作区路径]
# 需要本机装好 Extension Pack for Java（redhat.java / vscjava.vscode-java-debug）。
set -euo pipefail
cd "$(dirname "$0")/.."
WORKSPACE="${1:-/tmp/lc-vscode-test}"

# 测试宿主用的是独立的扩展目录，先把本机的 Java 扩展拷进去
mkdir -p .vscode-test/extensions
for d in "$HOME"/.vscode/extensions/redhat.java-* "$HOME"/.vscode/extensions/vscjava.*; do
  name="$(basename "$d")"
  [ -d ".vscode-test/extensions/$name" ] || cp -R "$d" .vscode-test/extensions/
done
rm -f .vscode-test/extensions/extensions.json

npm run compile
node test/vscode/runTest.js "$WORKSPACE"
