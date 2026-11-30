<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## 产品阶段

DonoCraft 已收口为 MVP 初版（早期试用阶段）。当前不再新增产品功能，以 bug 修复、稳定性与使用体验优化为主；新功能须获得用户明确授权。除非用户明确要求兼容，否则不要为已淘汰的界面、Schema、项目文件、配置格式或示例数据保留向后兼容。优先移除过时路径，并直接更新夹具和测试。

## 开源复用优先

- 后续新增能力或功能时，先调研 GitHub 等渠道是否已有成熟的开源项目、组件或实现方案；能满足需求的，优先复用、集成或基于其二次开发，尽量避免重复造轮子。
- 选型应核对官方仓库及文档，评估许可证、维护状态、功能适配度、与当前技术栈及桌面场景的兼容性、接入和后续维护成本，不仅凭 Star 数判断成熟度。
- 优先复用当前项目已有依赖和能力；引入外部项目时保持改动聚焦，不为单个功能照搬不需要的整套架构。
- 在对应变更记录或专题文档中记录采用的项目链接、版本及选择原因；没有合适方案、或自行实现更简单可靠时，简要说明原因后再实施。

## 桌面端范围

- DonoCraft 软件仅面向桌面端，不考虑移动端。后续界面设计、实现、优化和验收均以桌面使用场景为准。
- 除非用户明确改变产品范围，否则不新增移动端适配、移动端专用交互或移动端布局验收，不再检查手机、平板视口或生成移动端验收截图。
- 继续验证桌面窗口缩放、分栏调整、不同桌面分辨率和系统显示缩放下的可用性。

## 功能交付

- 每项功能完成并通过相关检查后，立即提交该功能并将当前分支推送到已配置的远端。每个提交应保持聚焦，不包含工作树中无关的变更。
- 所有推送到 GitHub 的提交，其 commit message 必须使用中文。

## 项目变更记录

- 后续每次项目改动都必须留下文档记录，包括功能、缺陷修复、界面、架构、配置及项目文档的变更。
- 默认统一记录在 `docs/CHANGELOG.md`；较复杂的改动可以另建专题文档，并在统一记录中链接。已有专题文档可继续更新，无需重复描述。
- 每条记录必须包含变更时间（日期、时间及明确时区）、更改内容、原因或目的、影响范围，以及验证结果；未验证的部分和已知限制必须如实注明。
- 变更记录应与对应改动一起完成、提交和推送，不得只用 commit message 代替文档，也不得把计划或未完成的功能记为已交付。

## 验证范围

- 默认按改动影响范围执行针对性验证，不为每次改动运行全量回归。优先验证实际受影响的行为、调用方和关键边界；界面调整优先相关桌面交互/冒烟检查，必要时补类型检查或构建。
- 只有涉及广泛的核心共享逻辑、依赖/构建链变更、影响范围无法明确界定，或针对性检查暴露跨模块问题时，才扩大回归范围；执行前说明扩大范围的具体原因。
- 相关检查通过且没有新增代码改动、失败或未解决疑点后，不重复或继续扩大测试。文档、变更记录和测试结果说明的更新，本身不要求重跑已通过的产品测试。
- 交付时如实列出已执行的验证及重要未覆盖项，不把未执行的全量回归或平台验收写成通过。
