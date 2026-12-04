# Triage Labels

技能用五个固定的 triage 角色说话。本文件把角色映射到本仓库实际使用的标签字符串。

| 角色 | 本仓库的标签 | 含义 |
| --- | --- | --- |
| `needs-triage` | `needs-triage` | 待维护者判断该不该做 |
| `needs-info` | `needs-info` | 等报告人补充信息 |
| `ready-for-agent` | `ready-for-agent` | 已完整规格化，可以交给无人值守的 agent |
| `ready-for-human` | `ready-for-human` | 需要人来实现 |
| `wontfix` | `wontfix` | 不做 |

技能提到某个角色时（例如"打上 AFK-ready 标签"），用上表第二列对应的字符串。

本仓库用本地 markdown 存放 issue，因此这些标签实际写进 issue 文件顶部的 `Status:` 行，而不是某套线上的 label 系统。
