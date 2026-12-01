# CAG — Context Anti-contamination Governance

**上下文防污染治理**：一套给 AI 助手 / Agent 用的技能（Skill），解决长对话、多主题任务里一个常见问题——

> 旧话题的意图、旧结论、旧拒绝，被自动带进新任务，影响当前判断。

版本：1.0.0 · 语言：中文优先 · 纯文档技能，无可执行代码

## 它做什么

CAG 不存储记忆，也不替代任何安全策略。它是一套**治理流程**，让 Agent 在每次任务前静默检查：历史信息该不该参与当前任务、该以多大影响力参与。

核心机制：

- **CAS（Context Admission Score）**：历史信息的准入评分——来源、确认度、相关性、必要性等达标才准入
- **CRS（Contamination Risk Score）**：污染风险评分——旧判断、推测、过期信息、情绪泛化等风险越高，隔离越强
- **L0–L4 隔离等级**：从完全准入到判断隔离，分级处理历史信息
- **信息分类**：区分事实（F）、偏好（P）、意图（I）、判断（J）、假设（H），不让推测冒充事实

核心原则：人格连续，记忆分区；历史可追溯，判断可更新；当前请求和当前证据优先决定当前任务。

## 文件结构

```
SKILL.md                        # 技能主体（治理规则全文）
references/scoring-guide.md     # CAS / CRS 评分指南
references/workflow-checklist.md# 工作流检查清单
tests/test-cases.md             # 验收测试案例 T1–T10
VERIFICATION.md                 # 如何验证本技能（给验证者）
```

## 安装

把本仓库文件放到你的助手技能目录下即可，例如：

- Muse：`~/workspace/custom-skills/cag/`
- 其他支持 SKILL.md 格式的 Agent：放到其技能加载路径，并按该平台要求补充注册文件

技能默认静默运行，只在发现显著污染风险时提示用户。

## 如何验证

见 [VERIFICATION.md](VERIFICATION.md)。仓库自带 10 个验收案例（T1–T10），欢迎在不同模型 / 平台上实测后通过 Issues 回报结果。

## 边界说明

- 安全、隐私和工具权限属于硬约束，不能被本技能的评分覆盖
- CAG 不声称拥有底层不存在的隔离或记忆修改能力；在不具备底层权限时，它如实说明能力边界

## License

MIT
