# Agent Prompt 目录

所有内置 Agent 的模型指令和文本模板统一放在此目录。业务模块从 `./prompts/index.cjs` 引用，Prompt 文件只处理文本，不读取项目、不访问数据库、不调用模型、不执行工具。

| 文件 | 内容 |
| --- | --- |
| `index.cjs` | 统一导出入口 |
| `agent.cjs` | Dono 名称、主系统指令、规划/确认编辑模式、专职协作规则，以及 `buildAgentInstructions` |
| `completion.cjs` | 无工具的逐项完成核验指令、遗漏补做规则及核验反馈模板 |
| `storyboard.cjs` | 主 Agent 与分镜顾问共用的叙事、镜头节奏、可执行性和修改复核规则 |
| `context.cjs` | 项目概况、镜头、剧本、项目设定、编辑对象、附件和本轮消息的模板，以及 `buildTurnInput` |
| `memory.cjs` | 对话摘要指令、历史对话、项目记忆、用户偏好的模板 |
| `specialists.cjs` | 编剧/分镜角色指令、独立输入模板和返回提案的说明 |
| `tools.cjs` | 工具描述、参数描述、工具结果中的模型提示；运行限制由业务模块传入 |

## 组装方式

```js
const { buildAgentInstructions, renderUserMessage } = require('./prompts/index.cjs');
const instructions = buildAgentInstructions({ mode: 'ask', collaboration: 'specialists' });
const messageBlock = renderUserMessage(message);
```

- 系统指令按“主指令 → 模式规则 → 已启用的协作规则”组装。
- 本轮输入按“历史对话 → 项目概况 → 相关镜头 → 用户偏好 → 项目设定 → 项目记忆 → 剧本 → 已批准方案 → 用户消息”组装，再追加编辑对象和附件资料。
- 模板使用具名参数和普通 JavaScript 函数。用户消息、剧本和附件保留为数据，不作为模板或代码执行。
- 数据检索、排序、截断、预算统计、权限检查、工具参数 Schema 与执行逻辑仍在各业务模块里。Prompt 文案不能替代实际权限检查。
- 操作轮结束时由 `agent-completion.cjs` 复用适配器结构化请求核验要求与回执，缺项仅补做一次；错误证据、失败工具和待应用/待确认状态另由运行器检查。语义判断仍依赖模型，边界与验证见 [Agent 可靠性](../../docs/AGENT_RELIABILITY.md)。
- 界面文案、业务报错、用户安装插件的描述，以及用户自己的生图/视频提示词不属于内置 Agent Prompt。

## 修改与验证

修改身份或总体行为看 `agent.cjs`；共用分镜创作规则看 `storyboard.cjs`；专职分工看 `specialists.cjs`；工具使用说明看 `tools.cjs`；上下文结构看 `context.cjs` 和 `memory.cjs`。

新增 Prompt 在本目录定义并通过 `index.cjs` 导出，业务模块不要再内联模型指令。保持文件间单向依赖，不从此目录反向引用运行模块。

运行 `npm test` 和 `npm run desktop:agent-smoke`（后者需先 `npm run build`）。桌面打包规则包含本目录的所有 `.cjs` 模块，打包检查也会核对它们。

这些文件由 Electron 主进程加载，修改后需要完整退出并重启 Electron；只刷新界面不会更新后台 Prompt。
