# Minis Agent（开发暂名）

独立 Android Agent 应用开发工作区。保留用户提供的 Minis Plus 界面，优先复用 DSHGo/DSH 的运行时与能力，不从零实现 Agent 循环。

## 当前状态

- 已从用户 APK 原样保存 HTML 界面，SHA-256 记录在 `reference/provenance.json`。
- 旧需求文档仅作参考；“必须原生、禁止 WebView”已被用户撤销。
- 已提取可编辑界面，原始样式和页面骨架保留；旧 APK 的简易模型调用已替换。
- 网页已接入请求回执、会话、工具详情、一次性审批、问题回答、模型选择与只读历史接口。
- 新增受限 Dart 桥，直接复用 DshClient / ChatTranscript；Flutter 页借用本机连接，不向 HTML 暴露凭据。
- 已在独立 DSHGo 源码分支接入工作主页、资产、桥包与独立应用 ID `dev.minis.agent`。
- 独立测试包默认关闭上游更新控制器与更新源，并拦截更新检查、下载、安装及权限入口；针对真实 Flutter 控制器的回归测试由云端运行。
- 项目上下文与显式原文续接已做隔离测试；完整语义检索、阶段摘要及自动压缩尚未实现。
- APK 构建、Android 真机、真实模型与手机工具闭环尚未验收。离线测试不是这些能力已可交付的证明。

## 工程约束

1. 不修改当前安装的 DSHGo，不读取或迁移它的密钥、会话或账号。
2. 独立包名、独立存储；发布前移除上游品牌及未授权素材。
3. 一套引擎、一套会话与权限事实源；界面不可伪造工具成功。
4. 未知执行结果不自动重放；敏感操作保留明确授权。
5. 项目原文永久保留，续接数据可追溯；不把固定截取消息冒充长期记忆。
6. 用户可编辑空间与具有宿主权限的主界面分开隔离，空间不能直接获取凭据或原生桥。

## 目录

- `reference/`：原始界面、历史需求和附件哈希，作为不可覆盖的视觉基准。
- `upstream/`：上游源码检出，许可证与版本必须随复用记录。
- `docs/`：架构决策和可复现的验证记录。
- `web/`：原始风格的工作界面及项目/通信逻辑。
- `integration/minis_host/`：独立 Dart 白名单桥与隔离测试。
- `integration/flutter/`：原生 WebView 宿主页源文件。
- `scripts/`：可重复打包和锁定上游版本的接线脚本。

## 验证

```sh
npm ci --ignore-scripts
npm test
npm run build:web
npm run upstream:prepare
npm run fork:check
npm run fork:apply
npm run publish:check
npm run source:verify
```

`fork:check` 不写入；`fork:apply` 只改 `upstream/dsh-go` 独立副本。它核对锁定提交与上次接管的文件哈希，不覆盖其他改动。原生/桥包源码只在外层 integration 修改，再重新应用。

网页测试包括显式的模拟宿主回执，禁止联网，不借用现有 DSH 或真实密钥。Dart 桥可单独执行 `dart pub get`、`dart analyze`、`dart test`。Flutter/Android 验证另行执行，不能以网页测试代替。

SDK、包缓存和构建物放在 `.tools/`、`build/` 等忽略目录，不作为源码交付内容。

本机初步探测：ARM64 Ubuntu，可用 Node/Python/Git，PATH 中未发现 Java、Flutter、Gradle、Android 构建工具。APK 编译路线仍需落实；不承诺手机本地已能出包。

已准备 GitHub Actions 手动云编译配置，使用固定上游提交，不自动上传源码或启动任务。部署前由用户指定目标仓库，核对授权及已有内容；不得用登录成功代替仓库权限验证，也不得覆盖未知远端历史。流程与开发签名限制见 [云编译说明](docs/cloud-build.md)。实际云构建与真机结果必须单独记录，不能从本地测试推断成功。

发布前还需审查并替换上游图标、品牌素材及不需要的模块，明确默认隐私设置，并提供许可证要求的对应源码。未来启用自有更新前须先建立独立发布通道和固定签名；当前开发副本不应直接作为正式产品发布。
