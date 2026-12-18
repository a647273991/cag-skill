# GitHub 云编译（尚未在托管 Runner 实跑）

## 上传边界

先由用户提供自己的仓库地址并确认可见性，建议初期使用私有空仓库。不要把 GitHub Token、模型密钥或签名密码贴进聊天。

此工程上传的是自有界面、桥包、接线脚本和上游版本锁；云端会重新检出完整的固定版本 DSHGo。手机上的 SDK、下载缓存、当前 DSHGo 数据以及旧交接需求文档不在上传清单。

```sh
npm run publish:check
```

该检查只生成白名单与基础凭据告警，不会 git add、commit、push 或创建仓库。它不是完整的秘密审计；推送前仍需人工核对文件与仓库可见性。

## 执行方式

源码推入用户仓库后，在 Actions 选择「构建个人 Agent 测试 APK」，手动 Run workflow。配置没有 push/PR 自动触发，也没有创建 Release 或回写仓库的权限。

托管 Runner 使用 Linux x86_64、JDK 17、Flutter 3.47.7、Node 24.22.3，按 Flutter 与启动库的配置安装必要 Android SDK/NDK，不安装模拟器。启动此任务会在临时 Runner 上接受 Android SDK 许可证。GitHub Actions 的可用分钟、存储和计费取决于用户账号；运行前核对账号额度，不自动购买算力。

构建顺序：

1. 安装网页开发依赖（禁用安装脚本），跑离线测试。
2. 检出锁定的上游提交，应用独立包名与工作台接线。
3. Flutter 宿主页类型检查、关闭上游更新的控制器回归测试与独立 Dart 桥包测试。
4. 构建 ARM64 Ubuntu/Node/DSH 完整运行时，再构建 APK。
5. 核对包名、签名、SHA-256，只保存测试产物 7 天。

成功后的 Artifacts 包含测试 APK、SHA256SUMS 和构建信息。该流程不会安装 APK、配置模型、导入手机数据或自动操作手机。

## 重要限制

- 云端流程尚未实跑；本地只检查脚本、YAML 结构与离线测试，不宣称已出包。
- 当前是开发测试包，不使用用户发布密钥。每个 Runner 产生的开发签名可能不同，后续不保证能覆盖升级；固定签名和数据迁移方案完成前，不要在此测试包中保存唯一的重要数据。
- 新应用 ID 为 `dev.minis.agent`，不覆盖当前 DSHGo。包名隔离仍须通过真实安装核对。
- 原生系统能力保留上游权限门；完整手机权限与行为需要真机验收。
- 上游更新在控制器和源配置两层默认关闭；其 Flutter 运行行为仍需云端回归测试和真机验证，不宣称完成原生安装安全审计。
- 品牌素材、图标、默认隐私设置及非目标模块尚需清理，不能把本开发包当成正式产品公开发布。
- 首次云编译失败时依据具体错误修改，不自动反复运行或在其他服务重放构建。

## 已核对的上游依据

- [DSHGo 构建脚本](https://github.com/ccch1mneyyy/dsh-Go/blob/08231b70d121ae2431bc8c9469536c4da81412df/tooling/build-apk.sh)
- [DSHGo 运行时构建](https://github.com/ccch1mneyyy/dsh-Go/blob/08231b70d121ae2431bc8c9469536c4da81412df/runtime/build-runtime.sh)
- [DSHGo CI 工具版本](https://github.com/ccch1mneyyy/dsh-Go/blob/08231b70d121ae2431bc8c9469536c4da81412df/.github/workflows/ci.yml)
- [Flutter Android 默认版本](https://github.com/flutter/flutter/blob/3.47.7/packages/flutter_tools/gradle/src/main/kotlin/FlutterExtension.kt)
