/*!
 * StudyDesk · tools.js
 * 工具注册表：知识库、计划、代码体检、笔记、提醒、时间。
 */
(function () {
  'use strict';

  var S = window.WBStore;

  function parseWhen(input) {
    var now = new Date();
    var s = String(input || '').trim();
    if (!s) return new Date(now.getTime() + 3600 * 1000);

    var iso = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})/);
    if (iso) {
      var d0 = new Date(+iso[1], +iso[2] - 1, +iso[3], +iso[4], +iso[5], 0, 0);
      if (!isNaN(d0)) return d0;
    }

    var dayOffset = 0;
    if (/后天/.test(s)) dayOffset = 2;
    else if (/明天|明早|明晚/.test(s)) dayOffset = 1;
    else if (/今天|今晚/.test(s)) dayOffset = 0;

    var hm = s.match(/(\d{1,2})[:：](\d{2})/);
    var hOnly = s.match(/(\d{1,2})\s*[点时]/);
    var h = hm ? +hm[1] : hOnly ? +hOnly[1] : 20;
    var min = hm ? +hm[2] : 0;
    if (/下午|晚上|今晚|明晚/.test(s) && h < 12) h += 12;
    if (/凌晨/.test(s) && h >= 12) h -= 12;

    var target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset, h, min, 0, 0);
    if (!/今天|今晚|明天|明晚|后天/.test(s) && target <= now) {
      target.setDate(target.getDate() + 1);
    }
    if (target <= now && dayOffset === 0) {
      // 「今天 20:00」已经过了：顺延到明天
      target.setDate(target.getDate() + 1);
    }
    return target;
  }

  function fmtWhen(d) {
    return d.toLocaleString('zh-CN', {
      month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
    });
  }

  function create(context) {
    var tools = [
      {
        name: 'search_notes',
        description: '在本地知识库里搜索学习笔记。开始规划前，先查一下用户已有的笔记。',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string', description: '关键词，例如「可变默认参数」「异常处理」' } },
          required: ['query']
        },
        handler: function (args) {
          var results = S.searchNotes(args.query);
          return {
            query: args.query,
            count: results.length,
            results: results.map(function (n) {
              return {
                title: n.title,
                snippet: n.content.replace(/\n/g, ' ').slice(0, 220),
                tags: n.tags
              };
            })
          };
        }
      },
      {
        name: 'create_plan',
        description: '把学习目标拆成可执行的任务清单，显示在右侧「今日计划」。任务要具体、带预计分钟数。',
        parameters: {
          type: 'object',
          properties: {
            goal: { type: 'string', description: '这次计划的目标' },
            tasks: {
              type: 'array',
              description: '3–6 个任务，按执行顺序',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string', description: '任务标题' },
                  minutes: { type: 'integer', description: '预计分钟数' }
                },
                required: ['title', 'minutes']
              }
            }
          },
          required: ['goal', 'tasks']
        },
        handler: function (args) {
          var tasks = Array.isArray(args.tasks) ? args.tasks.filter(function (t) { return t && t.title; }) : [];
          if (!tasks.length) return { error: '任务列表为空' };
          var plan = S.setPlan(args.goal, tasks);
          context.onPlan(plan);
          return {
            planId: plan.id,
            goal: plan.goal,
            totalMinutes: plan.tasks.reduce(function (a, t) { return a + t.minutes; }, 0),
            tasks: plan.tasks
          };
        }
      },
      {
        name: 'review_current_code',
        description: '读取右侧「我的作业」编辑器里的 Python 代码，运行 AST 规则、doctest、冒烟测试和覆盖率，返回分数与主要问题。用户说“检查我的作业/代码”时必须调用。',
        parameters: {
          type: 'object',
          properties: {
            code: { type: 'string', description: '可选；不传则读取编辑器里的代码' }
          }
        },
        timeout: 180000,
        handler: async function (args) {
          var code = String(args.code || context.getCode() || '');
          if (!code.trim()) return { error: '编辑器里没有代码，先让用户粘贴作业或载入示例' };
          var res = await context.reviewCode(code);
          if (res.error) return { error: res.error };
          S.addReview({
            score: res.score,
            grade: res.grade,
            coverage: res.coverage,
            issues: res.issues.length,
            high: res.issues.filter(function (i) { return i.severity === 'high'; }).length,
            failedTests: res.tests.filter(function (t) { return t.status === 'fail' || t.status === 'error'; }).length,
            testsTotal: res.tests.length,
            topIssues: res.issues.slice(0, 3).map(function (i) { return { line: i.line, title: i.title, severity: i.severity }; })
          });
          context.onReview(res);
          return {
            score: res.score,
            grade: res.grade,
            issues: res.issues.length,
            highPriority: res.issues.filter(function (i) { return i.severity === 'high'; }).length,
            coverage: res.coverage.pct,
            failedTests: res.tests.filter(function (t) { return t.status === 'fail' || t.status === 'error'; }).length,
            topIssues: res.issues.slice(0, 4).map(function (i) {
              return { line: i.line, title: i.title, severity: i.severity };
            })
          };
        }
      },
      {
        name: 'save_note',
        description: '把这次得到的重要结论存进本地知识库，下次可以直接搜到。',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '笔记标题' },
            content: { type: 'string', description: '笔记正文，可以包含代码' },
            tags: { type: 'array', items: { type: 'string' }, description: '标签，例如 Python、易错' }
          },
          required: ['title', 'content']
        },
        handler: function (args) {
          if (!args.title || !args.content) return { error: '标题和内容不能为空' };
          var note = S.addNote({ title: args.title, content: args.content, tags: args.tags || [] });
          context.onNotes();
          return { noteId: note.id, title: note.title, tags: note.tags };
        }
      },
      {
        name: 'schedule_reminder',
        description: '安排一个复习/学习提醒。用户提到「明天考试」「今晚」「几点」时调用。',
        parameters: {
          type: 'object',
          properties: {
            topic: { type: 'string', description: '提醒主题' },
            when: { type: 'string', description: '时间，例如「今晚 20:00」「明天 09:00」「2026-12-14T09:00」' },
            note: { type: 'string', description: '可选备注' }
          },
          required: ['topic', 'when']
        },
        handler: function (args) {
          var at = parseWhen(args.when);
          var rem = S.addReminder({ topic: args.topic, note: args.note || '', at: at });
          context.onReminders();
          return { reminderId: rem.id, topic: rem.topic, at: at.toISOString(), human: fmtWhen(at) };
        }
      },
      {
        name: 'get_current_time',
        description: '获取当前本地日期和时间。需要计算「今晚/明天」时先调用。',
        parameters: { type: 'object', properties: {} },
        handler: function () {
          var now = new Date();
          return {
            iso: now.toISOString(),
            local: now.toLocaleString('zh-CN', { hour12: false }),
            weekday: '日一二三四五六'.charAt(now.getDay())
          };
        }
      }
    ];

    return tools;
  }

  window.WBTools = { create: create, parseWhen: parseWhen, fmtWhen: fmtWhen };
})();
