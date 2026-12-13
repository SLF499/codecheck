# StudyDesk · 个人 AI 学习工作台

> **不是聊天框，是一个会把事做完的学习工作台。**
>
> 你说目标，Agent 先查你的笔记，再排计划、跑代码体检、把结论写回知识库、安排提醒；每一步都有执行轨迹，右侧留下可以继续用的产物。

**在线体验**：<https://slf499.github.io/codecheck/workbench.html>
**代码体检（工具）**：<https://slf499.github.io/codecheck/>
**源码**：<https://github.com/SLF499/codecheck>

![StudyDesk 工作台](screenshots/wb-live.png)

---

## 它解决什么问题

大学生的真实学习场景不是“问一句答一句”，而是：

- 明天要考试，但不知道从哪开始；
- 作业写完了，但没人 review；
- 笔记散在几个地方，复习时找不到；
- 计划做了一堆，执行时没有反馈；
- 提醒设在手机里，和正在做的事是断开的。

StudyDesk 把这些串成一个闭环：**目标 → 计划 → 工具执行 → 产物 → 下一次还能用**。

---

## 3 分钟演示

1. 打开工作台（首次等 Pyodide 预热，约 10 秒），到「设置」填一次 API Key（模型默认 `deepseek-v4-flash`，已勾选「关闭思考」）。
2. 目标框里保持默认：

   > 明天下午考 Python，帮我复习可变默认参数和异常处理，并检查我写的作业。

3. 点「开始执行」。Agent 会：
   - `search_notes` 查「可变默认参数」「异常处理」两条笔记；
   - `review_current_code` 读取右侧作业编辑器，跑出 **43 分 / 9 个问题 / 覆盖率 35%**；
   - `create_plan` 生成 5 个任务、共 85 分钟；
   - `schedule_reminder` 安排「明天 09:00 考前提醒」；
   - `save_note` 把这次体检的扣分点写回知识库。
4. 右侧立即出现：今日计划、作业体检、知识库、提醒。
5. 追问「把计划改成 60 分钟以内，再加一个 21:00 的提醒」——Agent 会基于当前计划重排，并新增提醒。

> 没有 Key 时，笔记、计划、提醒仍可用；Agent 执行会提示先去设置。

### 换一个“通识”目标

点「通识问答」预设：

> 用通俗的话解释 Transformer 的注意力机制，给我一个 30 分钟复习提纲；如果知识库不够，就生成一张通识知识卡。

Agent 会先搜知识库，发现只有一张概括卡，就调用 `research_topic` 让「AI 通识研究员」生成一张新卡（QKV 类比、softmax、多头、位置编码、易错点），自动入库；再排 30 分钟计划。

---

## 知识库：61 张卡 + 按需研究

工作台不是只带 6 条示例笔记：

![知识库](screenshots/wb-knowledge-hub.png)

- **8 个知识包**：Python、算法与数据结构、高数/线代/概率、英语、学习方法、AI/LLM、求职面试、写作与通识；
- **61 张内置知识卡**：每张都是可检索的短卡，不是百科全文；
- **导入资料**：支持 `.md` / `.txt` / `.json`，按标题自动拆成多张卡；
- **AI 通识研究员**：知识库没有的通识/跨学科问题，`research_topic` 现场生成结构化知识卡（概念、要点、例子、易错点）并入库；
- **记忆检索**：标题 6 分、标签 4 分、正文 2 分的关键词打分，取前 4 条。

**为什么不是“把 AI 所有知识装进本地”？** 不现实，也没必要。真正的全面性是四层：

1. **模型通识**：DeepSeek 本身的世界知识，负责开放问题；
2. **精选知识卡**：61 张高频考点/概念，负责“考试和复习”；
3. **你的资料**：教材/笔记导入，负责“这门课”；
4. **按需研究 + 记忆**：不会的现场生成卡，学过的存下来。

专业结论仍然建议核对教材/老师；知识卡上会标来源（内置 / 导入 / AI 通识 / 我的笔记）。

---

## 为什么不是“API + 聊天口”

| 普通聊天框 | StudyDesk |
|---|---|
| 输出一段文字 | 输出**计划、体检报告、笔记、提醒**四类产物 |
| 模型说“你要复习” | `create_plan` 真的生成可勾选清单 |
| 模型说“代码有问题” | `review_current_code` 真的在浏览器里跑 AST + 测试 + 覆盖率 |
| 关掉就忘 | 本地知识库、计划、提醒持久化，下次接着用 |
| 没有执行过程 | 每一步 trace：思考 → 工具 → 观察 → 下一步 |

**一句话：调用 API 只是入口，编排、执行、验证、留下状态才是产品。**

---

## 架构

```
┌──────────────┐
│  目标输入     │
└──────┬───────┘
       ▼
┌──────────────────────────────┐
│  Agent Runtime（wb/runtime.js）│
│  Provider：OpenAI 兼容接口     │
│  Loop：assistant → tool_calls  │
│        → observation → final   │
│  Max 6 steps / 工具超时 / trace │
└──────┬───────────────────────┘
       ▼
┌──────────────────────────────────────────┐
│  Tool Registry（wb/tools.js）             │
│  search_notes / research_topic            │
│  create_plan / review_current_code        │
│  save_note / schedule_reminder            │
│  get_current_time                         │
└──────┬───────────────────────────────────┘
       ▼
┌──────────────────────────────┐
│  本地状态（wb/store.js）       │
│  笔记 / 计划 / 提醒 / 体检记录  │
│  localStorage，无后端          │
└──────┬───────────────────────┘
       ▼
┌──────────────────────────────┐
│  UI（workbench.js）            │
│  trace / 计划 / 体检 / 提醒     │
└──────────────────────────────┘
```

### 文件

| 文件 | 作用 |
|---|---|
| `workbench.html` | 工作台页面 |
| `workbench.css` | 深色工作台主题 |
| `workbench.js` | UI 控制器、工具上下文、渲染、提醒轮询 |
| `wb/runtime.js` | 迷你 Agent Runtime：Provider + 工具循环 + 事件 |
| `wb/tools.js` | 7 个工具的 JSON Schema 与执行器 |
| `wb/seed.js` | 8 个知识包、61 张内置知识卡 |
| `wb/store.js` | 本地数据、迁移、计划/提醒/体检记录 |
| `analyzer.py` | 代码体检分析器（与 CodeCheck 共用） |
| `workbench.webmanifest` | PWA 清单 |

### 技术点

- **DeepSeek function calling**：`tools` + `tool_choice:auto`，模型返回 `tool_calls`，前端执行后以 `role:tool` 回填，最多 6 步；
- **关闭思考**：DeepSeek V4 默认把 token 花在 reasoning 上，`content` 可能为空；Runtime 默认 `thinking:{type:'disabled'}`，并在空正文时给出可操作提示；
- **工具注册表**：每个工具都有 JSON Schema、超时、错误包装；工具失败不会中断整个 Agent；
- **真实执行**：`review_current_code` 用 Pyodide 在浏览器内跑 CPython + `analyzer.py`，代码不出本机；
- **本地记忆**：61 张卡的本地检索 + 关键词打分；Agent 每次规划前先查；
- **AI 通识研究员**：`research_topic` 内部再调一次模型，生成结构化知识卡并入库；这是“多 Agent 分工”的雏形；
- **提醒**：`parseWhen` 解析「今晚 20:00 / 明天 09:00 / 2026-12-14T09:00」，页面开着时轮询触发 `Notification`；
- **可替换 Runtime**：Provider 和 Tool 接口是独立的，学长如果提供 Super Agent 的具体框架，可以替换 Runtime/Provider，工具和 UI 不动。

---

## 代码体检工具

工作台里的「作业体检」不是 mock，复用了 [CodeCheck](README-codecheck.md) 的分析器：

- 12 条 AST 规则：可变默认参数、裸 `except`、`eval/exec`、`== None`、`range(len(...))`、函数过长等；
- `doctest` + 按类型注解/默认值生成的冒烟测试；
- `sys.settrace` 行覆盖率；
- 一键修复 5 类问题，AST 改写 + `ast.parse` 校验 + 复检。

示例作业：**43 分 / 9 个问题 / 2 个高危 / 覆盖率 35%**；CodeCheck 里一键修复后 **85 分（+42）**。

---

## 边界与下一步

**现在能做**

- 单个学习目标 → 计划/体检/笔记/提醒的完整闭环；
- 本地持久化，刷新不丢；
- 手机可用，可加到主屏幕；
- 无后端、无数据库、无上传。

**现在不能做**

- 浏览器关掉后提醒不会触发（没有后端定时任务）；
- 没有真实 Web 搜索/浏览器工具；
- 只支持 Python 单文件 + 标准库；
- 单 Agent，不是多 Agent 协作；
- 班级/多人同步还没有。

**下一步**

1. 多 Agent：Planner / CodeCoach / Reviewer 分工；
2. Web 搜索 + 浏览器工具（MCP）；
3. 在线班级提交与教师端汇总；
4. 多语言与自定义规则集；
5. 提醒的后端定时与推送。

---

## 本地运行

```bash
cd codecheck
node serve.js
# 打开 http://127.0.0.1:8000/workbench.html
```

无构建步骤；Pyodide 优先走 npmmirror，失败回退本地 `pyodide/`。

---

## 相关

- [CodeCheck 代码体检说明](README-codecheck.md)
- 答辩材料：`../答辩/StudyDesk-答辩.pptx` / `.pdf`（如果已生成）
