---
name: "my-create-prd"
description: "从 Feature 上下文编写或维护 PRD，供人工评审与研发使用。"
compatibility: "需要可读取的目标项目及 mai-specs/NNN 需求上下文；遵循项目已有目录与命令约定。"
metadata:
  author: "andy"
  source: "assets/skills/my-create-prd/SKILL.md"
---

项目根有 `.agents/rules/sdd-governance.md` 或用户要求风险分级时，先按[风险评审契约](../my-create-feature/references/risk-review.md)关联业务不变量与 AC 反例。缺契约时报告缺口，不假定满足。

# 编写产品规格

基于 Feature 上下文与现有产品行为，生成可评审、可指导研发的 PRD。内容结构按 Profile 和实际模板选择，交互与原型细则按需读取引用。

## 阶段契约

先读取本作用域的[共享阶段契约](../my-create-feature/references/stage-contracts.md)，核对有效需求来源、Profile、模板、产物路径和授权。一次调用只完成本阶段，返回实际产物、证据与缺口；后续调用、修复复评和全局 Phase / ROADMAP 由 编排 Skill 或主编排者安排。连续授权内主编排者继续推进，独立调用保持边界。

## 前置条件

- 已确定目标 Feature，`BRIEF.md` 已记录核心需求；缺项先列明，无法唯一定位时先澄清。

## 个人偏好记忆

若已安装 my-create-memory，按[个人记忆接入约定](../my-create-memory/references/sdd-integration.md)在开始时读取当前场景的已生效偏好。只有明确长期偏好、修订或有复用价值的用户纠正才条件触发抽取；默认异步委派，主任务继续，同一证据不重复派发。已作为子任务运行时仅回传证据，由主 Agent 统一委派，不递归派发。无新证据不生成记忆；收尾核对实际落盘结果。

## 工作流

若有 `context/REQUIREMENTS.md`，先逐项核对范围、不变量、数值、排除项及验收基线在 PRD 的去向，标注变更依据和未决分歧。候选建议不得当成已确认需求。已有 PRD 保留有效 AC 与人工批注。

### Step 1：读取上下文

- 读取项目规则、Feature 的 `BRIEF.md`、`context/_INDEX.md` 及索引关联的需求资料。
- 核对设计、文案、业务数据等输入的实际内容与覆盖范围；无法读取或解析的标记未核验。原始素材只读。

### Step 2：探索代码库

- 阅读项目 README，定位需求涉及的模块、接口、数据模型，识别现有行为、技术约束和复用机会。
- 涉及界面或用户文案时，优先复用已沉淀的项目原型基线，缺省抽样目标端最相近的页面、公共组件、设计 token、术语和文案。

### Step 3：梳理需求

- 按用户场景明确本次范围、功能增量及业务规则，建立与验收的对应关系。
- 区分已确认需求、代码事实和假设；关键业务歧义交需求负责人确认，不因现有实现降低验收条件。
- 涉及既有行为时明确兼容、旧数据处理与业务规则的有效维护源；临时例外写清范围和退出条件。偿债需求的 AC 同时说明保留行为与可观察的成本改善，不凭技术偏好扩张产品目标。

### Step 4：生成或更新 PRD

- 按共享契约选模板：已有文档增量维护；新文档优先显式模板，simple 用项目 `mai-specs/_templates/simple/PRD.tmpl.md` 或本 Skill 的 [简版模板](assets/templates/PRD.simple.tmpl.md)，standard 用项目 `mai-specs/_templates/PRD.tmpl.md`。存在但不可用的覆盖模板须报告，不绕过。按项目 `mai-specs/FEATURE_LAYOUT.json` 登记路径产出，缺省为 `spec/PRD.md`。模板缺失时说明缺口，先交付已明确部分的草稿。
- 只要有界面改动，默认创建静态 HTML 高保真原型（无界面改动的纯文案调整仅列文案表）：已有项目基线 `mai-specs/_ui/PROTOTYPE_BASELINE.md` 时直接复用基线快速产出；首次涉及界面或用户可见文字、或基线需刷新时，读取并遵循 [交互、文案与静态原型规范](references/interaction-and-copy.md)，按最短路径探索并沉淀基线。章节与细节按模板及本次范围裁剪。
- 已有 PRD 与原型增量维护，保留人工批注和有效约定。产物限于 PRD 及必要图表、静态原型与项目原型基线，不修改实现或项目模板。

### Step 5：质量检查

- 核对范围与验收覆盖、图文与资源一致性、编号引用和链接。
- 无 PRD 的 Feature 后补产品规格时迁入原有效来源中的 AC，保留 ID，并回传设计引用与 BRIEF 有效源的同步任务；同步未完成不能宣称切换就绪。
- 检查 Mermaid 语法；生成原型时检查相关展示与交互。未执行的渲染或运行检查如实标明。
- 检查关键用户旅程是否已有可判定的验收场景；新链路复杂、业务预期含糊或已有测试计划受需求变更影响时，考虑补充业务测试规划。
- 发现业务测试缺口时，回传缺口、建议动作、依据和对交付的影响；由编排者决定是否调用 `my-create-test-plan`，本 Skill 不自行派发其他阶段。已有覆盖与安排不重复。

### Step 6：收尾

- 将实际产物加入 BRIEF 索引，保持当前 Phase，不自行批准或推进阶段。
- 报告产物、缺口及已有技术方案需要同步的影响项。

## 下一步

最终答复给出一个优先下一步和可直接发送的请求，带实际 Feature 编号或路径：

- 有阻塞时，先明确首要待确认问题。
- 无阻塞时，进入技术设计；`my-create-design` 可用时给出调用请求，已有设计则提示同步更新。

## 项目 UI 门禁（lingshu-ai）

- 凡涉及 `packages/ui`、`apps/web-*` 或 `apps/desktop-agent` 的需求，必须先读取 `.agents/skills/lingshu-ui-ux/SKILL.md` 及其对应 `references/`，在 PRD 中对齐视觉阶梯、零紫色、去 ERP 化、文案去研发化与 `@lingshu/ui` 复用约束；验收标准须纳入 `web-design-guidelines` 离线逐行审计。
- 本段为项目定制内容，升级 `mai` 资产时请使用 `mai sync --conflict merge` 保留。
