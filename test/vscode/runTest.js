// 用本机已装的 VSCode 起一个扩展开发宿主，跑 test/vscode/suite.js
const path = require('path');
const { runTests } = require('@vscode/test-electron');

// 环境里若带 ELECTRON_RUN_AS_NODE，VSCode 会被当成纯 Node 跑，必须去掉
delete process.env.ELECTRON_RUN_AS_NODE;

(async () => {
  const extensionDevelopmentPath = path.resolve(__dirname, '../..');
  const extensionTestsPath = path.join(__dirname, 'suite.js');
  const workspace = process.argv[2] || '/Users/fangtudou/ComputerScience/Projects/lc-debug-demo';
  const vscodeExecutablePath = '/Applications/Visual Studio Code.app/Contents/MacOS/Code';
  try {
    await runTests({
      vscodeExecutablePath,
      extensionDevelopmentPath,
      extensionTestsPath,
      launchArgs: [workspace, '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes'],
    });
    console.log('E2E RESULT: PASS');
  } catch (error) {
    console.error('E2E RESULT: FAIL', error);
    process.exit(1);
  }
})();
