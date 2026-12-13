/*!
 * StudyDesk · store.js
 * 本地持久化：设置、知识库、计划、提醒、体检记录。
 */
(function () {
  'use strict';

  var KEY = 'studydesk.v1';

  var SEED_NOTES = [
    {
      id: 'seed-1', title: '可变默认参数', tags: ['Python', '易错'],
      content: '默认参数在函数定义时只求值一次。def f(x=[]) 会让所有调用共享同一个列表。\n正确写法：def f(x=None):\n    if x is None:\n        x = []',
      createdAt: Date.now() - 86400000 * 2
    },
    {
      id: 'seed-2', title: '异常处理三条原则', tags: ['Python', '异常'],
      content: '1）不要裸 except；2）捕获具体异常；3）不要静默 pass。\n推荐：\n try:\n     ...\n except ValueError as e:\n     logging.exception(e)',
      createdAt: Date.now() - 86400000 * 2
    },
    {
      id: 'seed-3', title: 'doctest 怎么写', tags: ['测试', 'Python'],
      content: '在函数 docstring 里写交互示例：\n>>> add(1, 2)\n3\n然后运行 python -m doctest -v file.py。',
      createdAt: Date.now() - 86400000
    },
    {
      id: 'seed-4', title: '覆盖率怎么看', tags: ['测试'],
      content: '行覆盖率 = 实际执行到的语句行 / 总语句行。覆盖率高不代表逻辑对，但覆盖率低一定说明有代码没跑到。',
      createdAt: Date.now() - 86400000
    },
    {
      id: 'seed-5', title: '考试时间分配', tags: ['考试', '方法'],
      content: '先做会做的 60%，再回头攻难题；最后留 10 分钟检查拼写、边界和空输入。',
      createdAt: Date.now() - 86400000 * 3
    },
    {
      id: 'seed-6', title: 'Python 考试高频', tags: ['考试', 'Python'],
      content: '可变默认参数、浅拷贝/深拷贝、异常处理、文件编码、列表推导、作用域、is 与 == 的区别。',
      createdAt: Date.now() - 86400000 * 3
    }
  ];

  function defaults() {
    return {
      version: 1,
      settings: {
        base: 'https://api.deepseek.com',
        model: 'deepseek-v4-flash',
        key: '',
        thinkOff: true
      },
      notes: SEED_NOTES.slice(),
      plans: [],
      reminders: [],
      reviews: [],
      lastGoal: ''
    };
  }

  var data = null;

  function load() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return defaults();
      var d = JSON.parse(raw);
      if (!d || typeof d !== 'object') return defaults();
      var base = defaults();
      return {
        version: 1,
        settings: Object.assign(base.settings, d.settings || {}),
        notes: Array.isArray(d.notes) ? d.notes : base.notes,
        plans: Array.isArray(d.plans) ? d.plans : [],
        reminders: Array.isArray(d.reminders) ? d.reminders : [],
        reviews: Array.isArray(d.reviews) ? d.reviews : [],
        lastGoal: typeof d.lastGoal === 'string' ? d.lastGoal : ''
      };
    } catch (e) {
      return defaults();
    }
  }

  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
      return true;
    } catch (e) {
      return false;
    }
  }

  function init() {
    data = load();
    save();
    return data;
  }

  function uid(prefix) {
    return (prefix || 'id') + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function get() { return data; }

  function updateSettings(patch) {
    Object.assign(data.settings, patch);
    save();
  }

  function addNote(input) {
    var note = {
      id: uid('note'),
      title: String(input.title || '未命名笔记').slice(0, 60),
      content: String(input.content || '').slice(0, 4000),
      tags: Array.isArray(input.tags) ? input.tags.map(function (t) { return String(t).slice(0, 16); }).slice(0, 6) : [],
      createdAt: Date.now()
    };
    data.notes.unshift(note);
    save();
    return note;
  }

  function deleteNote(id) {
    data.notes = data.notes.filter(function (n) { return n.id !== id; });
    save();
  }

  function searchNotes(query) {
    var q = String(query || '').toLowerCase().trim();
    if (!q) return [];
    var terms = q.split(/\s+/).filter(Boolean);
    var scored = data.notes.map(function (n) {
      var text = (n.title + ' ' + n.content + ' ' + (n.tags || []).join(' ')).toLowerCase();
      var score = 0;
      terms.forEach(function (t) {
        if (n.title.toLowerCase().indexOf(t) !== -1) score += 6;
        if ((n.tags || []).join(' ').toLowerCase().indexOf(t) !== -1) score += 4;
        if (n.content.toLowerCase().indexOf(t) !== -1) score += 2;
      });
      return { note: n, score: score };
    }).filter(function (x) { return x.score > 0; });
    scored.sort(function (a, b) { return b.score - a.score; });
    return scored.slice(0, 4).map(function (x) { return x.note; });
  }

  function setPlan(goal, tasks) {
    var plan = {
      id: uid('plan'),
      goal: String(goal || '').slice(0, 120),
      tasks: tasks.map(function (t) {
        return { title: String(t.title).slice(0, 80), minutes: Math.max(1, Math.min(240, Number(t.minutes) || 15)), done: false };
      }),
      createdAt: Date.now()
    };
    data.plans.unshift(plan);
    data.plans = data.plans.slice(0, 12);
    save();
    return plan;
  }

  function activePlan() {
    return data.plans[0] || null;
  }

  function toggleTask(planId, index) {
    var plan = data.plans.filter(function (p) { return p.id === planId; })[0];
    if (!plan || !plan.tasks[index]) return null;
    plan.tasks[index].done = !plan.tasks[index].done;
    save();
    return plan;
  }

  function addReview(review) {
    var rec = Object.assign({ id: uid('review'), createdAt: Date.now() }, review);
    data.reviews.unshift(rec);
    data.reviews = data.reviews.slice(0, 20);
    save();
    return rec;
  }

  function addReminder(input) {
    var rem = {
      id: uid('rem'),
      topic: String(input.topic || '复习').slice(0, 60),
      note: String(input.note || '').slice(0, 200),
      at: input.at instanceof Date ? input.at.toISOString() : String(input.at),
      done: false,
      createdAt: Date.now()
    };
    data.reminders.unshift(rem);
    data.reminders = data.reminders.slice(0, 30);
    save();
    return rem;
  }

  function toggleReminder(id) {
    data.reminders.forEach(function (r) { if (r.id === id) r.done = !r.done; });
    save();
  }

  function deleteReminder(id) {
    data.reminders = data.reminders.filter(function (r) { return r.id !== id; });
    save();
  }

  function upcomingReminders(limit) {
    var now = Date.now();
    return data.reminders
      .filter(function (r) { return !r.done; })
      .sort(function (a, b) { return new Date(a.at) - new Date(b.at); })
      .slice(0, limit || 3);
  }

  function exportData() {
    return JSON.stringify(data, null, 2);
  }

  function importData(json) {
    var d = JSON.parse(json);
    if (!d || !Array.isArray(d.notes)) throw new Error('不是有效的 StudyDesk 备份');
    data = {
      version: 1,
      settings: Object.assign(defaults().settings, d.settings || {}),
      notes: d.notes,
      plans: Array.isArray(d.plans) ? d.plans : [],
      reminders: Array.isArray(d.reminders) ? d.reminders : [],
      reviews: Array.isArray(d.reviews) ? d.reviews : [],
      lastGoal: d.lastGoal || ''
    };
    save();
    return data;
  }

  function clearAll() {
    data = defaults();
    save();
  }

  window.WBStore = {
    init: init,
    get: get,
    save: save,
    uid: uid,
    updateSettings: updateSettings,
    addNote: addNote,
    deleteNote: deleteNote,
    searchNotes: searchNotes,
    setPlan: setPlan,
    activePlan: activePlan,
    toggleTask: toggleTask,
    addReview: addReview,
    addReminder: addReminder,
    toggleReminder: toggleReminder,
    deleteReminder: deleteReminder,
    upcomingReminders: upcomingReminders,
    exportData: exportData,
    importData: importData,
    clearAll: clearAll
  };
})();
