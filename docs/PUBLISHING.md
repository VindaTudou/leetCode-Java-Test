# 发布到 VSCode Marketplace

现在有两处分发方式：

| 方式 | 现在就能用 | 适合 |
| --- | --- | --- |
| GitHub Release 挂 `.vsix` | ✅ 已经这么做 | 自己/朋友用，`code --install-extension xxx.vsix` |
| VSCode Marketplace | ⬜ 需要 publisher 账号 | 公开上架，别人能直接在扩展面板搜到 |

## 一、准备账号（一次性）

1. 用 Microsoft 账号登录 <https://dev.azure.com>，随便建一个组织（Organization）。
2. 打开 <https://dev.azure.com/_usersSettings/tokens> → **New Token**：
   - Name：`vsce`
   - Scopes：选 **Custom defined** → 勾选 **Marketplace → Manage**（其余不用）
   - 复制生成的 token（只显示一次）
3. 创建 publisher（发布者 ID，全局唯一，会出现在扩展 URL 里）：

   ```bash
   npx --yes @vscode/vsce create-publisher <publisher-id>
   ```

   也可以用网页版：<https://marketplace.visualstudio.com/manage> → Create publisher。

   > `package.json` 里的 `publisher` 字段必须和这个 ID 完全一致。目前是 `fangtudou`。

## 二、发布

```bash
cd leetCode-Java-Test
npx --yes @vscode/vsce login <publisher-id>   # 粘贴上一步的 token
npm run package                               # 产出 vsix，先本地装一次确认
npm run publish                               # 发布当前版本
```

后续每次发版：

```bash
npx --yes @vscode/vsce publish patch   # 0.3.2 -> 0.3.3，自动改版本号并打 tag
# 或者手动改 package.json 的 version 后 npm run publish
```

发布成功后，扩展页在：

```
https://marketplace.visualstudio.com/items?itemName=<publisher-id>.leetcode-java-debugger
```

## 三、上架前的检查清单

- [x] `name` / `displayName` / `description` / `version` / `publisher`
- [x] `icon`（256×256 PNG，`assets/icon.png`）
- [x] `repository` / `homepage` / `bugs`（README 里的相对链接会被改写成 GitHub 链接）
- [x] `LICENSE`
- [x] `README.md`、`CHANGELOG.md`
- [x] `engines.vscode` 最低版本
- [x] `.vscodeignore` 排除了 `src/`、`out/test/`、`node_modules/`、`docs/`
- [ ] 扩展市场上不能有重名：`name` 在 publisher 下唯一，`displayName` 建议加个后缀区分
- [ ] 首次发布后，README 第一屏最好有一张截图/GIF

## 四、常见问题

**`ERROR Make sure to edit the README.md file before you publish`**
首次发布会要求 README 里有 marketplace 徽章或内容变更——通常填好 README 描述即可，不行就随便加一行。

**`ERROR The Personal Access Token you provided is not valid`**
token 过期（默认 30 天）或没勾 `Marketplace → Manage`。

**`ERROR Extension 'xxx' already exists`**
`name` 被占了，改 `package.json` 的 `name`（目录名和 GitHub 仓库名可以不动）。

**想撤回/下架**
<https://marketplace.visualstudio.com/manage> → 对应扩展 → Unpublish。

**只想给团队用**
不发布，直接把 `.vsix` 放 GitHub Release；或者发布后设为私有（Marketplace 不支持私有，需要自建 Open VSX 或内部 registry）。
