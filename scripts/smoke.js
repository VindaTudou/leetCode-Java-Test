// 用假的 vscode 模块跑一次 activate()，确保扩展加载与命令注册没有运行时错误。
const Module = require('module');
const noopEvent = () => ({ dispose() {} });
const channel = { appendLine() {}, append() {}, clear() {}, show() {}, dispose() {} };
const mock = {
  window: {
    createOutputChannel: () => channel,
    showErrorMessage: async () => undefined,
    showWarningMessage: async () => undefined,
    showInformationMessage: async () => undefined,
    showInputBox: async () => undefined,
    showQuickPick: async () => undefined,
    showTextDocument: async () => undefined,
    onDidChangeActiveTextEditor: noopEvent,
    activeTextEditor: undefined,
  },
  workspace: {
    getConfiguration: () => ({ get: (_k, d) => d, update: async () => {} }),
    onDidChangeTextDocument: noopEvent,
    getWorkspaceFolder: () => undefined,
    workspaceFolders: undefined,
    openTextDocument: async () => ({}),
  },
  commands: { registerCommand: () => ({ dispose() {} }), executeCommand: async () => {} },
  debug: {
    onDidStartDebugSession: noopEvent,
    onDidTerminateDebugSession: noopEvent,
    startDebugging: async () => true,
    breakpoints: [],
    activeDebugSession: undefined,
    SourceBreakpoint: class {},
  },
  env: { clipboard: { readText: async () => '' } },
  Uri: { file: (p) => ({ fsPath: p }) },
  ViewColumn: { Beside: 2 },
  ConfigurationTarget: { Workspace: 2, Global: 1 },
  extensions: { getExtension: () => undefined },
};
const original = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'vscode') return mock;
  return original.call(this, request, ...rest);
};
const extension = require('../out/src/extension.js');
const context = { subscriptions: [] };
extension.activate(context);
console.log(`SMOKE OK: 订阅 ${context.subscriptions.length} 项，命令已注册`);
extension.deactivate();
