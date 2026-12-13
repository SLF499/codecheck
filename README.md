# StudyDesk · 个人 AI 学习工作台

> **不是聊天框，是一个会把事做完的学习工作台。**
>
> 左边说目标，右边留下计划、代码体检、知识和提醒。一个工作台，不再分成两个程序。

**在线体验**：<https://slf499.github.io/codecheck/>
**源码**：<https://github.com/SLF499/codecheck>

![StudyDesk](screenshots/desk-final.png)

---

## 这是什么

StudyDesk 把「学习目标」变成四类可以继续用的产物：

| 你说 | 它留下 |
|---|---|
| 明天考 Python，帮我复习并检查作业 | 今日计划 + 代码体检报告 + 知识卡 + 提醒 |
| 解释 Transformer，给我一个复习提纲 | 通识知识卡 + 30 分钟计划 |
| 检查一下这份作业 | 43 分 / 9 个问题 / 覆盖率 35%，问题可点回行号 |

它不把「聊天」当终点。聊天只是入口，右侧工作区才是结果。

---

## 界面

**左边：对话**
- 一个大输入框 + 3 个快捷起点（明天考试 / 检查作业 / 通识问答）；
- Agent 的每一步是紧凑的 action 行：查知识库、运行代码体检、更新计划、安排提醒；
- 点 action 行才展开参数和结果，不把 JSON 糊在脸上；
- 没有 trace 编号、没有三栏仪表盘。

**右边：工作区**
- **计划**：可勾选任务、剩余分钟、进度；
- **代码**：内置代码编辑器 + 运行体检 + 分数/问题/覆盖率 + 未覆盖行标黄；
- **知识**：和当前目标相关的几知识卡，不是一上来铺 61 张；
- **提醒**：到点通知。

**浅色 / 深色**：默认浅色，右上角一键切换；偏好存在本机。
**手机**：左对话，右上角「工作区」滑出计划/代码/知识/提醒。

---

## 3 分钟演示

1. 打开 <https://slf499.github.io/codecheck/>（首次等 Pyodide 预热，约 10 秒）。
2. 右上角设置里填一次 API Key（默认 `deepseek-v4-flash`，勾选「关闭思考」）。
3. 输入框保持默认：

   > 明天下午考 Python，帮我复习可变默认参数和异常处理，并检查我写的作业。

4. 点发送。Agent 会：
   - `search_notes` 查「可变默认参数」「异常处理」；
   - `review_current_code` 读取代码页，跑出 **43 分 / 9 问题 / 35% 覆盖率**；
   - `create_plan` 生成 5 个任务、约 90 分钟；
   - `schedule_reminder` 安排考前提醒。
5. 右侧看计划；切到「代码」看体检结果；切到「知识」看相关卡。
6. 追问「把计划压到 60 分钟」——它会基于当前计划重排。

**通识演示**：点「通识问答」：

> 用通俗的话解释 Transformer 的注意力机制，给我一个 30 分钟复习提纲。

知识库只有概括卡时，`research_topic` 会让 AI 通识研究员生成一张新卡（QKV 类比、softmax、多头、位置编码、易错点）并自动入库，再排计划。

---

## 代码体检（内置，不跳转）

代码页不是外链，也不是弹窗：

- CodeMirror 编辑器 + 载入示例 / 清空 / 运行体检；
- Pyodide 在浏览器里跑 CPython，代码不出本机；
- 12 条 AST 规则、doctest、按类型注解构造的冒烟测试；
- `sys.settrace` 行覆盖率；
- 结果：43 分、9 个问题、2 个高危、覆盖率 35%；
- 问题可点回行号；未覆盖行可标黄。

旧版独立 CodeCheck 已归档到 `codecheck-legacy.html`，不再作为主入口；同一套 `analyzer.py` 现在内置在工作台里。

---

## 知识库：61 张卡 + 按需研究

![知识库](screenshots/desk-knowledge-overlay.png)

- **8 个知识包**：Python、算法与数据结构、高数/线代/概率、英语、学习方法、AI/LLM、求职面试、写作与通识；
- **61 张内置知识卡**，可搜索、按包筛选、点开看全文；
- **导入资料**：`.md` / `.txt` / `.json`，按标题自动拆成多张卡；
- **AI 通识研究员**：知识库没有的通识/跨学科问题，`research_topic` 现场生成结构化知识卡并入库；
- **来源标签**：内置 / 导入 / AI 通识 / 我的笔记。

**为什么不是“把 AI 所有知识装进本地”？** 不现实。真正的全面性是四层：模型通识 + 精选卡 + 你的资料 + 按需研究/记忆。工作台负责“需要时找得到，并标出来源”。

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
│  Max 6 steps / 工具超时 / 事件  │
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
│  知识卡 / 计划 / 提醒 / 体检    │
│  localStorage，无后端          │
└──────┬───────────────────────┘
       ▼
┌──────────────────────────────┐
│  UI（desk.js）                 │
│  左对话 / 右工作区             │
└──────────────────────────────┘
```

### 文件

| 文件 | 作用 |
|---|---|
| `index.html` | 工作台页面（左对话 + 右工作区） |
| `desk.css` | 浅色/深色主题、两栏布局 |
| `desk.js` | UI 控制器、代码页、知识/提醒/设置 |
| `wb/runtime.js` | 迷你 Agent Runtime：Provider + 工具循环 + 事件 |
| `wb/tools.js` | 7 个工具的 JSON Schema 与执行器 |
| `wb/seed.js` | 8 个知识包、61 张知识卡 |
| `wb/store.js` | 本地数据、迁移、计划/提醒/体检记录 |
| `analyzer.py` | 代码体检分析器 |
| `codecheck-legacy.html` | 旧版独立 CodeCheck（归档，不链接） |

### 技术点

- **DeepSeek function calling**：`tools` + `tool_choice:auto`，前端执行后以 `role:tool` 回填，最多 6 步；
- **关闭思考**：DeepSeek V4 默认把 token 花在 reasoning 上；Runtime 默认 `thinking:{type:'disabled'}`；
- **工具注册表**：JSON Schema、超时、错误包装；工具失败不中断整个 Agent；
- **真实执行**：Pyodide 在浏览器里跑 CPython + `analyzer.py`；
- **知识检索**：关键词打分（标题 6 / 标签 4 / 正文 2，取前 4）；
- **提醒**：`parseWhen` 解析「今晚 20:00 / 明天 09:00 / ISO」，页面开着时轮询 `Notification`；
- **可替换 Runtime**：Provider / Tool 接口独立；如果学长给 Super Agent 的仓库，可替换 Runtime 层，工具和 UI 不动。

---

## 边界

- 浏览器关掉后提醒不会触发（没有后端定时）；
- 没有真实 Web 搜索/浏览器工具；
- 只支持 Python 单文件 + 标准库；
- 单 Agent，不是多 Agent 协作；
- PDF/整本教材导入还没做（目前 md/txt/json）。

## 下一步

1. PDF/教材导入 + 向量检索；
2. 在线班级提交与教师端汇总；
3. 多 Agent（Planner / CodeCoach / Reviewer）；
4. 后端定时提醒；
5. Web 搜索/浏览器工具（MCP）。

---

## 本地运行

```bash
cd codecheck
node serve.js
# 打开 http://127.0.0.1:8000/
```

无构建步骤；Pyodide 优先走 npmmirror，失败回退本地 `pyodide/`。
