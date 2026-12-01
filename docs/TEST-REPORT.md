# 测试报告：真实题目 + 真实 VSCode

日期：2026-12-01　　环境：macOS + VSCode（redhat.java 1.58 / vscode-java-debug 0.60）+ Temurin 17

## 1. 用 LeetCode 插件拉下来的真题（题目来自 leetcode.cn）

题目文件由插件自带的 CLI（`show <id> -cx -l java`）生成，与插件点了「Show Problem」得到的文件一致；把空模板填上正确解法后测试。

| 题号 | 题型 | 解析用例 | 编译 | 运行输出 | 结果 |
| --- | --- | --- | --- | --- | --- |
| 3 | `String` 参数 | 3 组 | ok | `3` / 期望 `3` | ✅ |
| 104 | `TreeNode` 参数 | 3 组 | ok | `3` / 期望 `3` | ✅ |
| 155 | 设计题 `MinStack` | 1 组（6 个操作） | ok | `[null,null,null,null,-3,null,0,-2]` / 相同 | ✅ |

## 2. 真实 VSCode 里的断点验证

用 `@vscode/test-electron` 起一个扩展开发宿主（独立 profile，不影响日常窗口），脚本化执行：
打开文件 → 下断点 → `LeetCode: 调试当前题目` → 等会话 → 读 DAP 调用栈。

| 题目 | 断点位置 | 实际停住位置 | 结果 |
| --- | --- | --- | --- |
| 3 | `int best = 0;` | `p3/Solution.java` 同一行 | ✅ |
| 104 | `return 0;`（`root == null` 分支） | `p104/Solution.java` 同一行 | ✅ |
| 155 | `int min = stack.isEmpty() ...` | `p155/Solution.java` 同一行 | ✅ |

会话建立耗时：首次 5~7 秒（Java 语言服务器冷启动），之后 <1 秒。测试结束后没有残留 JVM 进程。

复现：`bash scripts/e2e-vscode.sh /tmp/lc-vscode-test`

## 3. 用户工作区扫描（`~/ComputerScience/CODE/LeetCode`）

| 文件 | 结果 |
| --- | --- |
| `p128/Solution.java` | ✅ 通过（补上 `import java.util.*;` 后） |
| `1.两数之和.java` | ❌ 代码本身语法错：`new HashMap<Integer, Integer>;` 缺 `()`、`return int[0];` 不合法 |
| `49.字母异位词分组.java` | ❌ 方法体为空，缺 `return` |
| `1.two-sum.java`、`49.group-anagrams.java` | ⚠️ 旧文件没有题目描述注释，解析不出用例（重新拉一次题即可） |

结论：插件侧的问题（导入、目录结构、断点串台）都已修复；上面两类失败是题解代码自身或旧文件的问题。
