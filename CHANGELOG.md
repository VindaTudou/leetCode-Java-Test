# Changelog

## 0.3.2

- 新增扩展图标（`assets/icon.png`），补 `repository` / `homepage` / `bugs` 元数据，为上架做准备
- 新增 [docs/PUBLISHING.md](docs/PUBLISHING.md)：发布到 Marketplace 的完整步骤与检查清单
- 清理死代码（未使用的 `waitForPort`、`describeMethod`、`isListLike`、`zeroLiteral`）
- README 补充「题解生成位置」和发布说明

## 0.3.1

- 修复：`leetcode.filePath` 是 application 级设置，之前写到工作区设置会失败，导致插件继续按 `4.xxx.java` 生成、调试时才搬家
- 现在扩展激活时就把 `p${id}/Solution.java` 写进用户设置，新拉的题直接生成在可调试的位置，**调试时不再新建文件或搬目录**
- 失败时会写日志，不再静默吞掉

## 0.3.0

- 新增「自定义用例调试」：点代码上方的按钮自己填用例，会记住上次输入（` .lcdebug/<题>/custom-case.txt`）
- 原来的调试/运行按钮改名为「默认用例调试」「默认用例运行」，「换用例」改名为「选择用例」
- 自定义用例支持设计题：用字面量 `\n` 分隔操作数组和参数数组

## 0.1.0

- 首个可用版本：解析题解文件 → 生成 Runner → javac → 运行 / JDWP attach 调试。
- 支持函数题（基础类型、数组、List、ListNode、TreeNode）与设计题。
- 命令：调试当前题目（F5）、运行当前题目（Ctrl+F5）、选择测试用例、初始化调试环境。
- 自动从 `@lc` 描述注释里解析 `Testcase Example` 与「示例」块，离线可用。
