# 主底座选择

采用 DSHGo Android 宿主 + Flutter 薄界面 + 用户已有 HTML 工作台。当前是实施方向，不是已经打通的功能。

## 复用边界

- DSHGo 的 Kotlin RuntimeController 管本机环境与引擎进程，保留其生命周期管理。
- 复用 `packages/dsh_client` 的 DshClient、HTTP/WS 通信、事件与审批协议；不重写 Agent 循环。
- 工作台使用独立 WebView 页面，不能把官方 DSH 网页专用 DOM 注入直接套在用户页面上。
- Flutter 使用窄的白名单桥承接 UI 请求，模型密钥和宿主 token 不暴露给 HTML。
- 项目状态与继承属于新增领域能力；先定义与引擎会话的稳定映射，再替换原页面 localStorage 的模拟数据模型。
- 动态空间运行在另一个不带主界面原生桥的受限容器；主界面审批不能由空间伪造。

## 需要改造的上游接缝

1. `app/lib/ui/web/` 与主页路由：将工作主页改为自有工作台，不保留两套工作 UI。
2. `app/lib/runtime/runtime_bridge.dart`：沿用 `dsh/runtime` 生命周期接口，不直通任意命令。
3. `packages/dsh_client/lib/src/session_api.dart`：复用 createSession / prompt / watch 等已存在客户端。
4. Android 包名、品牌资源、更新源和默认隐私设置：发布前统一更换并审计。
5. 构建依赖先保留完整，后续根据真实依赖图裁剪伙伴、酒馆等非目标模块。

## 构建条件

上游推荐 x86_64 Linux + JDK 17 + Flutter + Android SDK/NDK。需要先构建 runtime，再构建 APK。当前手机环境未具备上述工具链；本地 JS 验证和真正 APK 构建必须分别报告。

不自动创建 GitHub 仓库、上传源码、启用收费 CI 或借用已登录账号。需要外部构建资源时由用户明确授权。

## 参考

- https://github.com/ccch1mneyyy/dsh-Go/blob/main/docs/architecture.md
- https://github.com/ccch1mneyyy/dsh-Go/blob/main/app/lib/ui/web/web_view_page.dart
- https://github.com/ccch1mneyyy/dsh-Go/blob/main/ASSETS.md
- https://github.com/OpenMinis/OpenMinis/blob/main/BUILDING.md

OpenMinis 暂作系统能力参考，不引入第二套引擎。其现代 Android 执行方案的移植成本尚未核验。
