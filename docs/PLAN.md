# 开发计划：在 VSCode 里调试 LeetCode 的 Java 题目

> 一句话目标：用户用「LeetCode 插件」把题目拉到本地、写 Java 题解后，在本地的 `1.two-sum.java` 里直接打断点、单步、看变量——就像调试普通 Java 程序一样。

## 1. 背景：为什么现有插件不行

| 方案 | 现状 | 根本问题 |
| --- | --- | --- |
| 官方 LeetCode 插件（`LeetCode.vscode-leetcode`） | 有「测试 / 提交」 | 测试是把代码发到 **LeetCode 服务器**上跑，本地进程根本没有跑起来，无从断点 |
| `zheng.leetcodejava`（`xuwww/LeetCodeJava`） | 本地生成类文件、用反射调用方法、输入框填用例 | 只是「跑一下 + 打印」，**没有调试会话**；且要求方法为 `static`、指定目录结构、自己 `import leetcode.TreeNode` |
| Code Runner | 运行 | 同上，只运行不调试 |

结论：本地调试这件事没人做好，不是因为难，而是因为三件事没被串起来——**编译、驱动代码生成、调试器接入**。

## 2. 核心技术洞察（这决定了整个设计）

写代码前先验证了三条关键事实（都已本机实测）：

1. ~~LeetCode 的 Java 模板是 `class Solution`，`javac` 允许它放在 `1.two-sum.java` 里。~~
   **已由实测推翻**：`javac` 确实能编，但 **JDT（Java 语言服务器）拒绝非法标识符文件名**——redhat.java 直接报
   `'1.two-sum' is not a valid Java identifier`，断点请求根本到不了 JVM。
   结论：必须把题解整理成 `1.two-sum/Solution.java`（每题一个目录）。
2. **就地编译后，class 文件里的 `SourceFile` 属性就是原文件名 `1.two-sum.java`。**
   调试器靠 `SourceFile` + 源码根目录定位源码，因此把题目所在目录作为 `sourcePaths`，**用户在原始文件里打的断点能直接命中**——不需要复制文件、不需要改文件名、不需要移动代码。
3. **JDWP 是标准协议。** 我们完全自己 `spawn java -agentlib:jdwp=...`，再让 VSCode 的 Java 调试器 `attach` 上去。这样编译、classpath、编码、JVM 参数全部由我们掌控，不依赖 Java 语言服务器对项目的理解。

> 这三条把「必须把题解文件改造成能编译的工程」这个最大的坑绕开了。整个扩展是**只读用户源码、只额外生成一个 `Runner.java`** 的旁路工具。

## 3. 产品形态

### 3.1 用户流程（3 步）

1. 用 LeetCode 插件把题目拉到本地（新格式 `1.two-sum/Solution.java`；老文件一键整理），正常写题解。
2. 在编辑器里按 `F5`（或命令面板 `LeetCode: 调试当前题目`）。
3. 命中断点，开始单步 / 看变量。控制台里同时给出「你的输出 vs 示例期望输出」。

命令设计（`Ctrl+Shift+P`）：

| 命令 | 作用 |
| --- | --- |
| `LeetCode: 调试当前题目` | 生成 Runner → 编译 → 起 JVM → attach 调试 |
| `LeetCode: 运行当前题目` | 同上但只运行，不出调试器（看打印/耗时） |
| `LeetCode: 初始化调试环境` | 检查并写入推荐设置（`showCommentDescription` 等），开发 Java 扩展包提示 |
| `LeetCode: 选择测试用例` | 多组示例时切换；解析失败时手动粘贴 |

### 3.2 不做什么（划清边界，避免做成半成品）

- 不做登录、不调 LeetCode 接口、不做提交 → 这些官方插件已经做了。
- 不改写用户源码，不要求重命名文件，不引入 Maven/Gradle。
- 不接管「多文件项目 / 已有多模块工程」的场景（只处理单文件题解）。

## 4. 架构

```
┌────────────────────────────── VSCode 扩展（TypeScript） ──────────────────────────────┐
│                                                                                       │
│  problemFile.ts   读取当前 .java，解析 @lc 头（app/id/lang）、代码区（code=start/end）   │
│        │          以及注释里的题目描述                                                 │
│        ▼                                                                              │
│  skeleton.ts      解析 Java 签名：类名、构造器、public 方法、参数名与类型               │
│  examples.ts      解析用例：`Testcase Example:`（权威）→ `示例/输入:` 块（人类可读）    │
│        │                                                                              │
│        ▼                                                                              │
│  generator.ts     生成 __LcRunner.java：把 JSON 字面量转成 Java 字面量并逐参数调用      │
│        │          + 输出格式化（数组/链表/树 → LeetCode 打印格式）                      │
│        ▼                                                                              │
│  javac.ts         javac -g -encoding UTF-8 -d .lcdebug/<题目>/out <原文件> __LcRunner   │
│        │                                                                              │
│        ├── run:   spawn java -cp out __LcRunner  → OutputChannel                      │
│        └── debug: spawn java -agentlib:jdwp=...server=y,suspend=y → 等端口就绪          │
│                         │                                                             │
│                         ▼                                                             │
│                   debug.ts  vscode.debug.startDebugging(attach, sourcePaths=[题目目录]) │
│                         会话结束后 kill 子进程                                         │
└───────────────────────────────────────────────────────────────────────────────────────┘
```

产物目录（与源码完全隔离，可随时删）：

```
题目目录/1.two-sum.java          ← 用户唯一编辑的文件（断点打在这里）
.lcdebug/1.two-sum/
    ├── __LcRunner.java          ← 生成的驱动，每次运行前重新生成
    ├── Support.java             ← 必要时生成的 ListNode / TreeNode（用户自己解注释了就不生成）
    └── out/*.class              ← 编译产物（含 -g 调试信息）
```

### 4.1 用例从哪来（离线优先，这是体验的关键）

官方插件开启 `leetcode.showCommentDescription` 后，会在题解文件顶部写入：

```java
/*
 * @lc app=leetcode.cn id=1 lang=java
 *
 * Testcase Example:  [2,7,11,15]\n9
 *
 * 示例 1：
 * 输入：nums = [2,7,11,15], target = 9
 * 输出：[0,1]
 */
```

优先级：
1. `Testcase Example:` —— LeetCode 判题机用的原始用例（驼峰名、`\n` 分隔、无参数名），最权威。
2. `示例 N：输入：... 输出：...` —— 人类可读，带参数名和期望输出，用来做「输出比对」。
3. 剪贴板 / 输入框 —— 两者都拿不到时的兜底。

**不需要网络、不需要登录**，这是和「调接口拿用例」方案的本质区别。

### 4.2 生成器要做的事

把 `[2,7,11,15]` 变成 `new int[]{2,7,11,15}`，把 `[[1,2],[3,4]]` 变成 `new int[][]{{1,2},{3,4}}`，把 `[1,2,3]`（链表题）变成 `__Lc.buildList(new Integer[]{1,2,3})`，并按签名里的参数名对号入座。

题型分两类：
- **函数题**：`class Solution` + 一个 public 方法 → 声明参数变量、调用、打印返回值。
- **设计题**：`class MyStack` + 构造器 + 若干方法 → 按 `["MyStack","push","top"] / [[],[1],[]]` 顺序调用，逐个收集返回值。

类型支持矩阵（M1/M2）：

| 类型 | M1 | M2 | 说明 |
| --- | --- | --- | --- |
| `int/long/double/boolean/char/String` | ✅ | | |
| `int[]`、`int[][]`、`char[]`、`char[][]`、`String[]` | ✅ | | |
| `List<Integer>`、`List<String>`、`List<List<Integer>>` | ✅ | | 可变集合用 `ArrayList` |
| `ListNode`、`TreeNode` | ✅ | | 自动生成定义；输出时还原成数组 |
| `void` + 就地修改（如 `removeDuplicates`） | | ✅ | 打印被修改的参数 |
| `Node`（图/克隆图）、`Node.next/random`（复制链表） | | ✅ | 需要多套 Node 结构 |
| 多组用例批量跑 + 逐条比对 | | ✅ | |

## 5. 分阶段计划

### M0 可行性验证（已在做，半天）

- [x] 验证 `javac 1.two-sum.java` 可行，`SourceFile` 属性正确
- [x] 确认本机 JDK 17、Node 26、两个 Java 调试器（Oracle `jdk` / 新版 `java`）的配置字段
- [ ] 用 `jdb` 在 `Solution` 的方法体内下断点并命中（命令行验证 JDWP 通路）
- [ ] 在 VSCode 里用 attach 模式跑通一次真实断点（GUI 验证适配器）

**出口标准**：命令行 + GUI 各命中一次断点。

### M1 MVP（本次目标）

命令 `调试当前题目` / `运行当前题目`，支持函数题 + 基础类型/数组/链表/树。
**出口标准**：拿 3 道题实测——1.两数之和（`int[]`）、206.反转链表（`ListNode`）、54.螺旋矩阵（`int[][]`）——都能断点并打印出正确结果。

### M2 体验完善

设计题、就地修改题、多用例比对、设置自动修复、错误信息友好化（编译错误直接展示、解析失败给出可点击的兜底）。

### M3 发布

`vsix` 打包 → 本地安装自用 → （可选）上架 Marketplace：图标、README、CHANGELOG、Issue 模板。

## 6. 风险与对策

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| ~~断点绑定依赖 JDT 能解析非法文件名~~ **已实测：JDT 拒绝** | 断点变灰、不命中 | 已解决：扩展提供「整理成 `1.two-sum/Solution.java`」命令（F5 时也会弹窗询问），并写入 `leetcode.filePath` 让后续拉题直接用合法文件名 |
| Oracle `jdk` 调试器没有 `sourcePaths`，源码定位依赖它自己的项目模型 | attach 成功但断点不绑定 | 主路径只用 Red Hat `java`（`vscjava.vscode-java-debug`）；`jdk` 仅在用户强制指定时尝试，失败降级为「运行模式」 |
| `java` 调试器 launch 模式默认 `forceBuildBeforeLaunch: true`，纯文件夹会触发构建失败 | 启动报错 | 我们走 attach 模式，不触发构建；若将来加 launch 兜底，需提示关掉该设置 |
| 用户写成 `public class Solution` | javac 报文件名不匹配 | 捕获该错误，自动复制成 `.lcdebug/.../Solution.java` 编译，并提示断点会绑定到副本 |
| 用例解析失败（题目描述格式特殊） | 无法生成 | 三级降级：`Testcase Example` → 示例块 → 剪贴板/输入框 |
| 中文注释编码 | 乱码/编译失败 | 固定 `-encoding UTF-8`，读取按 UTF-8 |
| 端口占用 / 竞态 | attach 失败 | 随机空闲端口 + 轮询 TCP 就绪 + 失败重试一次 |
| JVM 常驻（suspend=y 后没人 attach） | 资源泄漏 | 会话结束 / 扩展 deactivate 时 kill；启动超时（10s）自动 kill |
| 调试器未安装 | 命令失败 | 启动前检测，弹窗引导安装 Java 扩展包 |

## 7. 验证方法

纯逻辑（解析、生成）用 `node --test` 单测覆盖，fixture 直接放真实题目文件。
整机链路用 `scripts/e2e.sh`：生成 Runner → javac → `java` 跑出结果 → `jdb` 挂上去验证断点行号有效。
GUI 链路给一份手动清单（见 README）。

## 8. 目录结构

```
leetcode-java-debugger/
├── package.json            # 扩展清单：命令、配置、激活事件
├── src/
│   ├── extension.ts        # 入口，注册命令
│   ├── problemFile.ts      # 定位/读取题目文件，切分代码区与描述区
│   ├── skeleton.ts         # Java 签名解析
│   ├── examples.ts         # 用例解析
│   ├── generator.ts        # Runner 生成
│   ├── javac.ts            # 编译与运行
│   ├── debug.ts            # JDWP + startDebugging
│   └── ...
├── test/                   # 单测 + fixtures
├── scripts/e2e.sh          # 命令行端到端验证
└── docs/                   # 本计划 + 格式笔记
```

## 9. 实施记录：真正踩到的坑

计划里的假设有一半在真机上被打翻了，记下来，避免以后再走一遍。

### 9.1 非法文件名不是「能编译就行」

`javac` 确实能编 `1.two-sum.java`（因为模板是 `class Solution`，没有 `public`），但**调试器要过 JDT 那一关**：

```
Failed to resolve main method codeLens: '1.two-sum' is not a valid Java identifier
```

JDT 根本不把这个文件当成编译单元，断点永远绑不上。**结论：文件名必须是合法标识符。**

### 9.2 同名类才是真正的杀手

改名成 `Solution.java` 之后又出问题：调试 two-sum 却跳进 reverse 的文件。
证据是 JDT 的编译输出目录里**只有一个** `Solution.class`——多个题目目录的 `class Solution` 在默认包里被合并成同一个类型，断点、栈帧的源码定位全部串台。

**结论：一道题一个 package**（`p1_two_sum/Solution.java` + `package p1_two_sum;`），全限定名唯一。package 声明放在 `// @lc code=start` 之前，LeetCode 提交只发标记之间的代码，不受影响。

### 9.3 用 TCP 探测 JDWP 端口会把调试器的连接吃掉

为了让 attach 前确认 JVM 就绪，最早的做法是 `net.connect(port)` 一下。结果 JVM 报：

```
Debugger failed to attach: handshake failed - connection prematurally closed
```

JDWP 的 socket transport **只接受一个连接**，探测本身就把这个名额用掉了。
**结论：等 JVM 自己打印 `Listening for transport dt_socket at address: <port>`，不要连它。**（本地 1:1 复现过。）

### 9.4 有 toString 反而先显示 `ListNode@13`

java-debug 的变量展示逻辑：

```java
if (isLazyLoadingSupported(value)) {   // 有 toString 的对象就支持懒加载
    varProxy.setLazyVariable(true);    // 先显示 ClassName@id
} else {
    value = formatDetailsValue(...);   // 才算 toString
}
```

**结论：给 `ListNode` / `TreeNode` 加 `toString()`（显示成 `[1,2,3]`），并开 `debug.autoExpandLazyVariables` 让它自动展开。**

### 9.5 入口和快捷键

`F5` 被内置调试命令抢、context key 在窗口恢复时来不及刷新，前几轮一直「按下没反应」。
**结论：入口做成编辑器里的 CodeLens（`// @lc code=end` 上方）+ 状态栏按钮；F5 仍然接管，但遇到非题目文件就原样交还给默认调试。** 另外，装完新版本必须重载窗口——扩展现在会检测「磁盘上的包比宿主进程新」并主动提示。

### 9.6 设置的作用域

`leetcode.filePath` 在 LeetCode 插件的 `package.json` 里是 `"scope": "application"` —— **只能写用户设置**。
最早写成了工作区设置，VSCode 直接拒绝，而代码把异常吞了，表现为「设置没生效、插件继续按 `4.题目名.java` 生成，调试时才被搬进 `p4/`」。
**结论：写设置要看清 scope；写入失败必须记日志。** 并且把写入提前到扩展激活时，用户拉题之前就生效。

### 9.7 当前能力边界

- `void` 就地修改题：只打印第一个参数（`removeDuplicates` 这类需要打印 `[k, nums...]`，还没做）。
- `Node`（图 / 随机指针链表）、`Map` 参数暂不支持。
- 一个 package 一个题目，题目目录由「整理」命令负责搬家。
