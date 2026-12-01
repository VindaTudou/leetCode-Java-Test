# LeetCode Java Debugger

在 VSCode 里**调试**用 LeetCode 插件拉的 Java 题目：断点、单步、看变量，就像调试普通 Java 程序。

官方 LeetCode 插件的「测试」是把代码发到服务器上跑，本地没有进程，所以断不了点。这个扩展在你本地补上「编译 → 驱动 → 调试会话」这一段。

## 功能

- 题解文件里（`// @lc code=end` 上方）有四个可点的链接：

  | 按钮 | 作用 |
  | --- | --- |
  | **默认用例调试** | 用题目里的示例跑，并在断点处停住（等同 F5） |
  | **默认用例运行** | 只跑一遍，打印「输出 / 期望 / 是否通过 / 用时」（等同 Ctrl+F5） |
  | **自定义用例调试…** | 自己填一组用例再调试 |
  | **选择用例** | 在多组默认用例之间切换 |

- **自定义用例**：点按钮后在输入框里填，格式和题目的「示例」一致：

  ```
  nums = [2,7,11,15], target = 9
  ```

  设计题（`class MyStack` 这种）用字面量 `\n` 分隔两行：

  ```
  ["MyStack","push","push","top","pop","empty"]\n[[],[1],[2],[],[],[]]
  ```

  输入会记住，存在 `.lcdebug/<题目>/custom-case.txt`，下次点开直接带出来。也可以先把用例复制到剪贴板——第一次打开时会自动填入。

- `LeetCode: 整理题目为可调试的目录结构`：把 `1.two-sum.java` 批量整理成 `p1/Solution.java`（原因见下）。
- `LeetCode: 初始化调试环境`：检查 `showCommentDescription`、JDK、Java 调试器，并写好上面的文件命名设置。

## 前置条件

1. JDK（`javac` 必须可用，JRE 不行）。
2. 一个 Java 调试器（二选一，推荐第一个）：
   - **Extension Pack for Java**（`vscjava.vscode-java-pack`，调试器类型 `java`）
   - Java Platform Extension for Visual Studio Code（`oracle.oracle-java`，类型 `jdk`）
3. LeetCode 插件（`LeetCode.vscode-leetcode`）。

## 推荐设置（扩展会自动写入，一般不用手动改）

```jsonc
{
  // 让 LeetCode 插件把题目描述（含示例输入/输出）写进题解文件，
  // 扩展才能离线解析出测试用例
  "leetcode.showCommentDescription": true,

  // 每题一个 package 目录 + Solution.java：
  // Java 语言服务器只认合法文件名，而且多道题的 class Solution 同名会互相干扰。
  // 注意这个设置是 application 级，只能写进「用户设置」。
  "leetcode.filePath": {
    "java": { "folder": "p${id}", "filename": "Solution.${ext}" }
  },

  // 让变量面板自动展开「懒加载」变量：否则 ListNode 会先显示成 ListNode@1a2b，
  // 要展开/悬停一次才变成 [1,2,3]
  "debug.autoExpandLazyVariables": true
}
```

扩展**激活时**就会把 `leetcode.filePath` 写进你的用户设置，所以之后拉的题直接落在 `p4/Solution.java`，
调试时不会再新建目录或搬文件。（老文件第一次调试仍会整理一次。）

## 用法

1. 用 LeetCode 插件拉一道题，写好题解。
2. 光标停在该文件里，按 `F5`。扩展会自动把题目整理成 `p1/Solution.java`（搬目录 + 补 `package` 和 `import java.util.*;`），不需要你确认。
3. 断点命中，开始调试。

> 已经有的一堆 `1.xxx.java` 可以一次性收拾：命令面板执行 `LeetCode: 整理题目为可调试的目录结构`，选「整理这个目录下的全部」。

运行结果会打印在「LeetCode 调试」输出面板里：

```
▶ 1.two-sum.java（示例 1）
▶ 输入：nums = [2,7,11,15], target = 9
▶ 输出：[0,1]
▶ 期望：[0,1]  ✅ 通过
▶ 用时：0.043 ms
```

## 它到底做了什么

```
1.two-sum.java ──(解析签名/示例)──► 生成 .lcdebug/1.two-sum/__LcRunner.java
                                  │
                                  ├─ javac -g -encoding UTF-8 -d out 1.two-sum.java __LcRunner.java
                                  │
                                  └─ java -agentlib:jdwp=... -cp out __LcRunner
                                              │
                                              └─ VSCode 调试器 attach（sourcePaths 指向题目目录）
```

三个关键点：

1. **文件名要合法，类名还不能撞**。LeetCode 插件默认给 `1.two-sum.java`，JDT 直接拒绝（`'1.two-sum' is not a valid Java identifier`）；就算改名成 `Solution.java`，每道题都叫 `class Solution`，JDT 会把它们当成**同一个类**，断点串台、调试跳到别的题。所以扩展把每道题整理成 `p1_two_sum/Solution.java` + `package p1_two_sum;`——每个题一个全限定名。package 声明在 `// @lc code=start` 之前，LeetCode 提交/测试只发送标记之间的代码，不受影响。
2. 编译的是**你手上那个文件**（`javac -g -d .lcdebug/<题>/out Solution.java`），class 里的 `SourceFile` 就是 `Solution.java`，断点自然绑得回来。
3. 编译、classpath、编码都由扩展控制，不依赖语言服务器理解你的工程；调试走标准 JDWP attach，不插桩、不改你的代码。

产物全部在 `.lcdebug/` 下（建议加进 `.gitignore`），删掉即恢复原样：

```
.lcdebug/
├── gen/                 # 每次运行前重写的驱动源码（__LcRunner.java / __Lc.java / ListNode.java …）
└── 1.two-sum/out/       # 这道题的 .class
```

注意**不要**把 `.lcdebug` 整个排除掉——`ListNode` / `TreeNode` 就定义在里面，排除后语言服务器会解析不到、满屏红波浪线（不影响调试，但很难看）。最多只排除编译产物：

```jsonc
{ "java.import.exclusions": ["**/.lcdebug/**/out/**"] }
```

## 支持的题型

| 类型 | 说明 |
| --- | --- |
| `int`/`long`/`double`/`boolean`/`char`/`String` | ✅ |
| `int[]`、`int[][]`、`char[]`、`char[][]`、`String[]` | ✅ |
| `List<Integer>`、`List<String>`、`List<List<Integer>>` | ✅ |
| `ListNode`、`TreeNode` | ✅ 用户没解注释定义时自动补一份，并带 `toString()`，变量面板直接显示 `[1,2,3]` |
| 设计题（`class MyStack` + 操作序列） | ✅ |
| `void` 就地修改（如 `removeDuplicates`） | 打印第一个参数 |
| `Node`（图 / 随机指针链表） | ❌ 暂不支持 |

## 配置项

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `leetcodeJavaDebug.javaPath` / `javacPath` | 空 | 留空则用 `JAVA_HOME` 或 PATH |
| `leetcodeJavaDebug.debuggerType` | `auto` | `auto` / `java` / `jdk` |
| `leetcodeJavaDebug.compileMode` | `inplace` | `inplace` 编译原文件；`copy` 复制成 `类名.java` 再编译 |
| `leetcodeJavaDebug.vmArgs` | 空 | 附加 JVM 参数，如 `-Xmx512m` |
| `leetcodeJavaDebug.workDirName` | `.lcdebug` | 生成物目录 |
| `leetcodeJavaDebug.compareExpected` | `true` | 与题目里的「输出」比对 |

## 常见问题

**断点变灰 / 不命中？**
先确认装的是 `vscjava.vscode-java-debug`。如果仍然不命中，把 `leetcodeJavaDebug.compileMode` 改成 `copy` 再试——此时调试的是 `.lcdebug/` 下的副本，断点要打在那份文件上。若确认是文件名问题，也欢迎反馈。

**提示「没能从题目描述里解析出测试用例」？**
打开 `leetcode.showCommentDescription`，重新拉一次题目；或者用 `LeetCode: 选择 / 输入测试用例` 粘贴示例。

**编译报 `class X is public, should be declared in a file named X.java`？**
把 `public class Solution` 改成 `class Solution`（LeetCode 模板本来就没有 `public`）。扩展也会自动复制一份合法文件名的副本兜底。

**为什么非要改成 `Solution.java`？**
Java 语言服务器（redhat.java / vscode-java-debug 背后的 JDT）只接受合法 Java 标识符作为文件名。`1.two-sum.java` 会让它解析失败，断点请求根本到不了 JVM。javac 本身不在乎，但调试必须过语言服务器这一关——这就是市面上那些「能跑不能调」的插件踩过的坑。

**调试 A 题却跳到 B 题的文件？**
根本原因是每道题都叫 `class Solution`。执行一次 `LeetCode: 整理题目为可调试的目录结构`，让每道题有自己的 package（`p1_two_sum/Solution.java`），就不会再串了。改结构之前，扩展会临时隐藏其它文件的断点兜底。

**macOS 上 F5 没反应？**
确认光标在含 `@lc` 标记的 Java 文件里（F5 只对这类文件生效，不影响其它 Java 工程）。

## 项目结构

```
src/
  extension.ts    命令注册、调试会话编排、日志
  problemFile.ts  解析 @lc 元信息、代码区、题目描述
  skeleton.ts     Java 签名解析（类/方法/构造器/参数类型）
  examples.ts     从描述里解析 Testcase Example 与示例输入输出
  javatype.ts     Java 类型树 + 字面量生成
  generator.ts    生成 __LcRunner / __Lc / ListNode / TreeNode
  pipeline.ts     串起解析与生成，管理 .lcdebug 目录
  java.ts         javac / java 调用、JDWP 启动
  debug.ts        调试器探测与 attach
  naming.ts       目录整理（p<题号> + package + import）
  result.ts       输出解析与期望比对
test/             18 个单测（含 javac/java 真跑、jdb 断点验证）
scripts/          批量扫描、真实 VSCode 端到端脚本
docs/             设计计划、踩坑记录、真机测试报告
```

## 开发

```bash
npm install
npm run compile              # tsc
npm test                     # 单测 + javac/java 端到端 + jdb 断点验证
node scripts/sweep.js <目录>  # 批量跑目录里的真实题解（解析/编译/运行/比对）
bash scripts/e2e-vscode.sh   # 真实 VSCode 里自动下断点、启动调试、读调用栈
npm run package              # 打包 vsix
```

真机测试结果（3/104/155 三道真题，含断点命中）见 [docs/TEST-REPORT.md](docs/TEST-REPORT.md)。

调试扩展本身：用 VSCode 打开本目录，按 F5（Extension Development Host）。

## 发布

- 自用/分发：`npm run package` 得到 `.vsix`，或直接下 GitHub Release 里的附件
- 上架 Marketplace：见 [docs/PUBLISHING.md](docs/PUBLISHING.md)

## License

[MIT](LICENSE)
