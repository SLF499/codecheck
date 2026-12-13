/*!
 * StudyDesk · workbench.js
 * 工作台 UI + Agent 控制器。
 */
(function () {
  'use strict';

  var S = window.WBStore;
  S.init();
  var data = S.get();

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  var state = {
    view: 'workbench',
    running: false,
    controller: null,
    code: '',
    cm: null,
    pyPromise: null,
    pyStatus: 'idle',
    plan: S.activePlan(),
    review: data.reviews[0] || null,
    lastGoal: data.lastGoal || '',
    packFilter: 'all',
    usedTools: [],
    toolEls: {}
  };

  var els = {};

  var PRESETS = {
    exam: '明天下午考 Python，帮我复习可变默认参数和异常处理，并检查我写的作业。',
    review: '帮我检查一下作业，指出最可能扣分的 2 个地方，并给 3 个测试建议。',
    plan: '今晚有 1.5 小时，帮我安排 Python 复习计划，并设一个 20:00 的提醒。',
    broad: '用通俗的话解释 Transformer 的注意力机制，给我一个 30 分钟复习提纲；如果知识库不够，就生成一张通识知识卡。'
  };

  var TOOL_META = {
    search_notes: { icon: '🔎', label: 'search_notes' },
    research_topic: { icon: '🧠', label: 'research_topic' },
    create_plan: { icon: '🗂', label: 'create_plan' },
    review_current_code: { icon: '🧪', label: 'review_current_code' },
    save_note: { icon: '📝', label: 'save_note' },
    schedule_reminder: { icon: '⏰', label: 'schedule_reminder' },
    get_current_time: { icon: '🕒', label: 'get_current_time' }
  };

  /* ------------------------------------------------------------------ 工具函数 */
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toast(msg, tone) {
    var el = els.toast;
    el.textContent = msg;
    el.className = 'toast show' + (tone === 'error' ? ' error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.className = 'toast'; }, 2600);
  }

  function fmtDate(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return '—';
    return d.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  }

  function fmtClock(iso) {
    var d = new Date(iso);
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  function localDatetimeValue(d) {
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }

  function download(text, filename) {
    var blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  function scrollMain() {
    els.main.scrollTop = els.main.scrollHeight;
  }

  /* ------------------------------------------------------------------ 设置 */
  function fillSettings() {
    els.setBase.value = data.settings.base || '';
    els.setModel.value = data.settings.model || '';
    els.setKey.value = data.settings.key || '';
    els.setThinkOff.checked = data.settings.thinkOff !== false;
    renderChip();
  }

  function renderChip() {
    var key = data.settings.key;
    els.modelChip.classList.toggle('ready', !!key);
    els.modelChip.classList.toggle('error', !key);
    els.modelChipText.textContent = key ? (data.settings.model || '已配置') : '未配置 Key';
    els.modelChip.title = key ? ('当前模型：' + data.settings.model) : '到设置里填 API Key';
  }

  function saveSettings() {
    var base = els.setBase.value.trim().replace(/\/+$/, '');
    var model = els.setModel.value.trim();
    var key = els.setKey.value.trim();
    if (!base || !model) { toast('Base URL 和模型不能为空', 'error'); return; }
    S.updateSettings({ base: base, model: model, key: key, thinkOff: els.setThinkOff.checked });
    renderChip();
    toast('设置已保存');
    els.settingsStatus.textContent = key ? 'Key 只保存在本机浏览器。' : '还没有 Key：Agent 无法运行，但笔记/计划/提醒仍可用。';
  }

  async function testConnection() {
    var setting = {
      base: els.setBase.value.trim().replace(/\/+$/, ''),
      model: els.setModel.value.trim(),
      key: els.setKey.value.trim(),
      thinkOff: els.setThinkOff.checked
    };
    if (!setting.base || !setting.model || !setting.key) { els.settingsStatus.textContent = '先把三项填完。'; return; }
    els.settingsStatus.textContent = '连接中…';
    var provider = new WBRuntime.Provider(setting);
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 30000);
    try {
      var r = await provider.chat([{ role: 'user', content: '只回复 ok，两个字。' }], [], ctrl.signal);
      els.settingsStatus.textContent = '连接成功：' + (r.message.content || '（空）').slice(0, 60);
    } catch (err) {
      els.settingsStatus.textContent = '连接失败：' + (err.message || err);
    } finally {
      clearTimeout(timer);
    }
  }

  /* ------------------------------------------------------------------ Python 引擎 */
  function engineNote() {
    if (state.pyStatus === 'loading') return 'Python 引擎加载中…（首次约 10 秒）';
    if (state.pyStatus === 'error') return 'Python 引擎加载失败；代码体检工具不可用，其他工具正常。';
    return '调用 review_current_code 后会出现在这里。';
  }

  function ensurePy() {
    if (state.pyPromise) return state.pyPromise;
    state.pyStatus = 'loading';
    if (!state.review) renderReview();
    var sources = [
      'https://cdn.npmmirror.com/packages/pyodide/0.28.0/files/',
      './pyodide/'
    ];
    state.pyPromise = (async function () {
      var py = null;
      var lastErr = null;
      for (var i = 0; i < sources.length; i++) {
        try {
          py = await loadPyodide({ indexURL: sources[i] });
          break;
        } catch (e) { lastErr = e; }
      }
      if (!py) throw lastErr || new Error('Pyodide 加载失败');
      var analyzer = await (await fetch('analyzer.py')).text();
      py.runPython(analyzer);
      state.pyStatus = 'ready';
      if (!state.review) renderReview();
      return py;
    })().catch(function (err) {
      state.pyStatus = 'error';
      state.pyPromise = null;
      if (!state.review) renderReview();
      throw err;
    });
    return state.pyPromise;
  }

  async function reviewCode(code) {
    if (!code || !String(code).trim()) return { error: '没有可体检的代码' };
    try {
      var py = await ensurePy();
      py.globals.set('SRC_CODE', String(code));
      var raw = py.runPython('analyze(SRC_CODE)');
      return JSON.parse(raw);
    } catch (err) {
      return { error: '代码体检失败：' + (err.message || err) };
    }
  }

  async function askResearcher(topic, angle) {
    if (!data.settings.key) throw new Error('还没有配置 API Key');
    var provider = new WBRuntime.Provider(data.settings);
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 60000);
    var system = [
      '你是 StudyDesk 的 AI 通识研究员。用中文把主题讲清楚，面向大学生。',
      '只输出严格 JSON，不要 markdown 代码块，不要多余解释。JSON 字段：',
      '{"title":"不超过24字","summary":"2-3句，先讲是什么，再讲为什么重要",',
      '"key_points":["4条，每条不超过50字"],"example":"一个具体例子或类比",',
      '"pitfalls":["3条常见误解或易错点"],"tags":["3个标签"]}',
      '不要编造具体数字、论文引用或时间；有争议就写“存在不同观点”。'
    ].join('\n');
    var user = '主题：' + topic + (angle ? '\n角度：' + angle : '');
    try {
      var resp = await provider.chat([
        { role: 'system', content: system },
        { role: 'user', content: user }
      ], [], ctrl.signal);
      var text = String(resp.message.content || '').trim();
      text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
      var card;
      try {
        card = JSON.parse(text);
      } catch (e) {
        var m = text.match(/\{[\s\S]*\}/);
        if (!m) throw e;
        card = JSON.parse(m[0]);
      }
      return {
        title: String(card.title || topic).slice(0, 40),
        summary: String(card.summary || text).slice(0, 600),
        key_points: Array.isArray(card.key_points) ? card.key_points.slice(0, 6).map(String) : [],
        example: String(card.example || '').slice(0, 400),
        pitfalls: Array.isArray(card.pitfalls) ? card.pitfalls.slice(0, 4).map(String) : [],
        tags: Array.isArray(card.tags) ? card.tags.slice(0, 4).map(String) : ['通识']
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /* ------------------------------------------------------------------ 侧栏 */
  function renderSide() {
    renderPlan();
    renderReview();
    renderNoteMini();
    renderRemMini();
    renderNav();
  }

  function renderNav() {
    els.navNotes.textContent = data.notes.length;
    els.navRems.textContent = data.reminders.filter(function (r) { return !r.done; }).length;
  }

  function renderPlan() {
    var plan = state.plan;
    if (!plan) {
      els.planTotal.textContent = '—';
      els.planBody.className = 'side-empty';
      els.planBody.textContent = 'Agent 排完计划后会出现在这里。';
      return;
    }
    var done = plan.tasks.filter(function (t) { return t.done; }).length;
    var total = plan.tasks.reduce(function (a, t) { return a + t.minutes; }, 0);
    var pct = plan.tasks.length ? Math.round(done / plan.tasks.length * 100) : 0;
    els.planTotal.textContent = total + ' min';
    els.planBody.className = '';
    els.planBody.innerHTML =
      '<p class="plan-goal">' + esc(plan.goal) + '</p>' +
      '<div class="plan-progress"><i style="width:' + pct + '%"></i></div>' +
      '<div class="plan-meta">' + done + '/' + plan.tasks.length + ' 完成 · ' + total + ' 分钟</div>' +
      plan.tasks.map(function (t, i) {
        return '<label class="plan-task ' + (t.done ? 'done' : '') + '" data-task-index="' + i + '">' +
          '<input type="checkbox" data-task="' + i + '"' + (t.done ? ' checked' : '') + '>' +
          '<span>' + esc(t.title) + '</span><em>' + t.minutes + 'm</em></label>';
      }).join('');
  }

  function reviewScore() {
    var rv = state.review;
    if (!rv) return 0;
    return Number(rv.score) || 0;
  }

  function reviewCoverage() {
    var rv = state.review;
    if (!rv || rv.coverage == null) return 0;
    if (typeof rv.coverage === 'number') return rv.coverage;
    return Number(rv.coverage.pct) || 0;
  }

  function reviewIssueCount() {
    var rv = state.review;
    if (!rv) return 0;
    if (Array.isArray(rv.issues)) return rv.issues.length;
    return Number(rv.issues) || 0;
  }

  function reviewTopIssues() {
    var rv = state.review;
    if (!rv) return [];
    if (Array.isArray(rv.topIssues)) return rv.topIssues;
    if (Array.isArray(rv.issues)) return rv.issues.slice(0, 3);
    return [];
  }

  function renderReview() {
    var rv = state.review;
    if (!rv) {
      els.reviewBody.className = 'side-empty';
      els.reviewBody.textContent = engineNote();
      return;
    }
    var score = reviewScore();
    var cov = reviewCoverage();
    var issues = reviewIssueCount();
    var top = reviewTopIssues();
    var color = score >= 75 ? '#5eead4' : score >= 60 ? '#fbbf24' : '#fb7185';
    var circ = 2 * Math.PI * 30;
    var dash = circ * Math.max(0, Math.min(100, score)) / 100;
    var totalTests = Number(rv.testsTotal) || 0;
    var testsLine = totalTests
      ? (rv.failedTests ? '<span style="color:#fb7185">' + rv.failedTests + ' 项测试失败</span>' : totalTests + ' 项测试通过')
      : '未运行测试';
    els.reviewBody.className = '';
    els.reviewBody.innerHTML =
      '<div class="review-score">' +
        '<div class="score-ring">' +
          '<svg viewBox="0 0 74 74">' +
            '<circle class="track" cx="37" cy="37" r="30"></circle>' +
            '<circle class="val" cx="37" cy="37" r="30" stroke="' + color + '" stroke-dasharray="' + dash.toFixed(1) + ' ' + circ.toFixed(1) + '"></circle>' +
          '</svg><b>' + score + '</b></div>' +
        '<div class="review-meta"><div class="review-grade">等级 <b>' + esc(rv.grade || '—') + '</b></div>' +
          '<div class="review-lines">' + issues + ' 个问题 · 覆盖率 <b>' + cov + '%</b><br>' + testsLine + '</div></div>' +
      '</div>' +
      (top.length ? '<div class="review-issues">' + top.map(function (i) {
        return '<div class="review-issue ' + (i.severity === 'high' ? '' : 'low') + '"><i></i><span>L' + i.line + ' ' + esc(i.title) + '</span></div>';
      }).join('') + '</div>' : '');
  }

  function renderNoteMini() {
    var notes = data.notes.slice(0, 3);
    if (!notes.length) { els.noteBody.className = 'side-empty'; els.noteBody.textContent = '还没有笔记。'; return; }
    els.noteBody.className = 'note-mini';
    els.noteBody.innerHTML = notes.map(function (n) {
      return '<div class="note-mini-item"><b>' + esc(n.title) + '</b>' + esc(n.content.replace(/\n/g, ' ').slice(0, 48)) + (n.content.length > 48 ? '…' : '') + '</div>';
    }).join('');
  }

  function renderRemMini() {
    var rems = S.upcomingReminders(3);
    if (!rems.length) { els.remBody.className = 'side-empty'; els.remBody.textContent = '还没有提醒。'; return; }
    els.remBody.className = '';
    els.remBody.innerHTML = rems.map(function (r) {
      return '<div class="rem-mini"><time>' + esc(fmtDate(r.at)) + '</time><span>' + esc(r.topic) + '</span></div>';
    }).join('');
  }

  /* ------------------------------------------------------------------ 视图：知识库 */
  function packCounts() {
    var counts = {};
    data.notes.forEach(function (n) { counts[n.pack || 'notes'] = (counts[n.pack || 'notes'] || 0) + 1; });
    return counts;
  }

  function packName(id) {
    var p = S.getPacks().filter(function (x) { return x.id === id; })[0];
    if (p) return p.title;
    if (id === 'notes') return '我的笔记';
    if (id === 'imported') return '导入资料';
    if (id === 'researcher') return 'AI 通识';
    return '未分类';
  }

  function renderPacks() {
    var counts = packCounts();
    var filter = state.packFilter;
    var html = '<button class="pack-card ' + (filter === 'all' ? 'active' : '') + '" data-pack="all"><b>全部</b><span>' + data.notes.length + ' 张</span></button>';
    S.getPacks().forEach(function (p) {
      var n = counts[p.id] || 0;
      if (!n) return;
      html += '<button class="pack-card ' + (filter === p.id ? 'active' : '') + '" data-pack="' + esc(p.id) + '" style="--pack-color:' + esc(p.color) + '">' +
        '<b>' + esc(p.title) + '</b><span>' + n + ' 张</span></button>';
    });
    var mine = (counts.notes || 0) + (counts.imported || 0);
    if (mine) {
      html += '<button class="pack-card ' + (filter === 'mine' ? 'active' : '') + '" data-pack="mine" style="--pack-color:#94a3b8"><b>我的资料</b><span>' + mine + ' 张</span></button>';
    }
    if (counts.researcher) {
      html += '<button class="pack-card ' + (filter === 'researcher' ? 'active' : '') + '" data-pack="researcher" style="--pack-color:#7dd3fc"><b>AI 通识</b><span>' + counts.researcher + ' 张</span></button>';
    }
    els.packStrip.innerHTML = html;
  }

  function renderNotes() {
    var q = (els.notesSearch.value || '').trim().toLowerCase();
    var pack = state.packFilter;
    var list = data.notes.filter(function (n) {
      if (pack === 'mine') {
        if (n.pack !== 'notes' && n.pack !== 'imported') return false;
      } else if (pack !== 'all' && n.pack !== pack) {
        return false;
      }
      if (!q) return true;
      return (n.title + ' ' + n.content + ' ' + (n.tags || []).join(' ')).toLowerCase().indexOf(q) !== -1;
    });
    els.notesCount.textContent = list.length + ' 条' + (pack !== 'all' ? ' · ' + packName(pack) : '');
    renderPacks();
    if (!list.length) {
      els.notesGrid.innerHTML = '<div class="side-empty" style="grid-column:1/-1;padding:20px">没有匹配的知识卡。换个关键词，或导入自己的资料。</div>';
      return;
    }
    els.notesGrid.innerHTML = list.map(function (n) {
      var src = n.source || '我的笔记';
      var cls = src === '内置' ? 'builtin' : src === 'AI 通识' ? 'ai' : src === '导入' ? 'imported' : 'mine';
      return '<article class="note-card">' +
        '<button class="del" data-note-del="' + esc(n.id) + '" title="删除">×</button>' +
        '<h4>' + esc(n.title) + '</h4>' +
        '<p>' + esc(n.content) + '</p>' +
        '<div class="note-foot">' +
          '<span class="note-src ' + cls + '">' + esc(src) + '</span>' +
          '<div class="note-tags">' + (n.tags || []).map(function (t) { return '<span>' + esc(t) + '</span>'; }).join('') + '</div>' +
        '</div>' +
      '</article>';
    }).join('');
  }

  function readFileText(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.onerror = reject;
      reader.readAsText(file);
    });
  }

  async function importNotesFiles(files) {
    var added = 0;
    var skipped = 0;
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      if (f.size > 2 * 1024 * 1024) { skipped++; continue; }
      var text = await readFileText(f);
      var baseName = f.name.replace(/\.[^.]+$/, '');
      if (/\.json$/i.test(f.name)) {
        var parsed;
        try { parsed = JSON.parse(text); } catch (e) { skipped++; continue; }
        var arr = Array.isArray(parsed) ? parsed : (parsed.notes || []);
        arr.forEach(function (n) {
          if (!n || !n.content) return;
          S.addNote({
            title: n.title || baseName,
            content: n.content,
            tags: n.tags || ['导入'],
            pack: 'imported',
            source: '导入'
          });
          added++;
        });
        continue;
      }
      var sections = text.split(/\n(?=#{1,3}\s+)/).filter(function (s) { return s.trim(); });
      if (sections.length > 1) {
        sections.forEach(function (sec) {
          var lines = sec.split('\n');
          var title = lines[0].replace(/^#{1,3}\s*/, '').trim() || baseName;
          var content = lines.slice(1).join('\n').trim() || sec;
          S.addNote({ title: title, content: content, tags: ['导入'], pack: 'imported', source: '导入' });
          added++;
        });
      } else {
        var chunks = [];
        for (var p = 0; p < text.length; p += 5500) chunks.push(text.slice(p, p + 5500));
        chunks.forEach(function (chunk, idx) {
          S.addNote({
            title: chunks.length > 1 ? baseName + '（' + (idx + 1) + '）' : baseName,
            content: chunk,
            tags: ['导入'],
            pack: 'imported',
            source: '导入'
          });
          added++;
        });
      }
    }
    if (added) {
      state.packFilter = 'imported';
      renderNotes();
      renderSide();
      toast('已导入 ' + added + ' 张知识卡' + (skipped ? '，跳过 ' + skipped + ' 个文件' : ''));
    } else {
      toast(skipped ? '没有导入：文件为空或格式不支持' : '没有可导入的内容', 'error');
    }
  }

  /* ------------------------------------------------------------------ 视图：提醒 */
  function renderReminders() {
    var list = data.reminders.slice().sort(function (a, b) {
      if (!!a.done !== !!b.done) return a.done ? 1 : -1;
      return new Date(a.at) - new Date(b.at);
    });
    if (!list.length) {
      els.reminderList.innerHTML = '<div class="empty-block"><div class="empty-orb">⏰</div><b>还没有提醒</b><p>Agent 会在你提到考试/今晚/几点时自动安排；也可以直接用上面的表单。</p></div>';
      return;
    }
    els.reminderList.innerHTML = list.map(function (r) {
      return '<div class="reminder-item ' + (r.done ? 'done' : '') + '">' +
        '<time>' + esc(fmtDate(r.at)) + '</time>' +
        '<span class="topic">' + esc(r.topic) + (r.note ? ' · ' + esc(r.note) : '') + '</span>' +
        '<button data-rem-toggle="' + esc(r.id) + '">' + (r.done ? '撤销' : '完成') + '</button>' +
        '<button data-rem-del="' + esc(r.id) + '">删除</button>' +
      '</div>';
    }).join('');
  }

  /* ------------------------------------------------------------------ 轨迹 */
  function resetTrace(goal) {
    state.usedTools = [];
    state.toolEls = {};
    els.trace.innerHTML =
      '<div class="user-goal"><div class="bubble">' + esc(goal) + '</div><div class="avatar">你</div></div>';
    scrollMain();
  }

  function argSummary(name, args) {
    args = args || {};
    if (name === 'search_notes') return 'query: ' + (args.query || '');
    if (name === 'research_topic') return 'topic: ' + (args.topic || '') + (args.angle ? ' · ' + args.angle : '');
    if (name === 'create_plan') {
      var n = Array.isArray(args.tasks) ? args.tasks.length : 0;
      return 'goal: ' + (args.goal || '') + ' · ' + n + ' 个任务';
    }
    if (name === 'review_current_code') return args.code ? 'code: 对话里提供的代码' : '读取当前编辑器里的代码';
    if (name === 'save_note') return 'title: ' + (args.title || '') + ' · ' + String(args.content || '').length + ' 字';
    if (name === 'schedule_reminder') return (args.topic || '') + ' · ' + (args.when || '');
    if (name === 'get_current_time') return '读取当前时间';
    var s = JSON.stringify(args);
    return s.length > 150 ? s.slice(0, 150) + '…' : s;
  }

  function addStep(ev) {
    var step = document.createElement('div');
    step.className = 'step';
    step.innerHTML = '<div class="step-dot">' + ev.step + '</div><div class="step-body"></div>';
    var body = step.querySelector('.step-body');
    if (ev.content) {
      var p = document.createElement('p');
      p.className = 'step-thought';
      p.textContent = ev.content;
      body.appendChild(p);
    }
    (ev.calls || []).forEach(function (call) {
      var meta = TOOL_META[call.name] || { icon: '⚙', label: call.name };
      var card = document.createElement('div');
      card.className = 'tool-card';
      card.dataset.call = call.id;
      card.innerHTML =
        '<div class="tool-head"><span class="tool-icon">' + meta.icon + '</span>' +
        '<span class="tool-name">' + esc(call.name) + '</span>' +
        '<span class="tool-status running">执行中</span></div>' +
        '<code class="tool-args" title="' + esc(JSON.stringify(call.args || {})) + '">' + esc(argSummary(call.name, call.args)) + '</code>' +
        '<div class="tool-obs">等待结果…</div>';
      body.appendChild(card);
      state.toolEls[call.id] = card;
    });
    els.trace.appendChild(step);
    scrollMain();
  }

  function updateToolStart(ev) {
    var card = state.toolEls[ev.id];
    if (!card) return;
    var status = card.querySelector('.tool-status');
    status.className = 'tool-status running';
    status.textContent = '执行中';
    var args = card.querySelector('.tool-args');
    if (ev.args && Object.keys(ev.args).length) {
      args.textContent = argSummary(ev.name, ev.args);
      args.title = JSON.stringify(ev.args);
    }
  }

  function summarizeTool(name, result) {
    if (!result) return '完成。';
    if (name === 'search_notes') {
      var rs = result.results || [];
      if (!rs.length) return '知识库里没有直接匹配的笔记。';
      return '找到 <b>' + rs.length + '</b> 条笔记：' + rs.map(function (r) { return esc(r.title); }).join('、');
    }
    if (name === 'research_topic') {
      return '生成知识卡《<b>' + esc(result.title) + '</b>》· ' + (result.keyPoints || []).length + ' 个要点 · 已存进知识库';
    }
    if (name === 'create_plan') {
      return '已生成 <b>' + (result.tasks || []).length + '</b> 个任务，共 <b>' + (result.totalMinutes || 0) + '</b> 分钟。';
    }
    if (name === 'review_current_code') {
      return '得分 <b>' + result.score + '</b> / 100 · 问题 <b>' + result.issues + '</b> 个（高危 ' + result.highPriority + '）· 覆盖率 <b>' + result.coverage + '%</b>' + (result.failedTests ? ' · 失败测试 ' + result.failedTests : '');
    }
    if (name === 'save_note') {
      return '已存进知识库：<b>' + esc(result.title) + '</b>';
    }
    if (name === 'schedule_reminder') {
      return '已安排：<b>' + esc(result.human || result.at) + '</b> · ' + esc(result.topic);
    }
    if (name === 'get_current_time') {
      return esc(result.local || '');
    }
    return '<b>完成</b>：' + esc(JSON.stringify(result).slice(0, 260));
  }

  function updateToolEnd(ev) {
    var card = state.toolEls[ev.id];
    if (!card) return;
    var status = card.querySelector('.tool-status');
    status.className = 'tool-status ' + (ev.status === 'error' ? 'error' : 'done');
    status.textContent = ev.status === 'error' ? '失败' : (ev.ms ? (ev.ms / 1000).toFixed(1) + 's' : '完成');
    var obs = card.querySelector('.tool-obs');
    if (ev.status === 'error') {
      obs.innerHTML = '<span class="bad">' + esc(ev.error || '工具执行失败') + '</span>';
    } else {
      obs.innerHTML = summarizeTool(ev.name, ev.result);
      if (state.usedTools.indexOf(ev.name) === -1) state.usedTools.push(ev.name);
    }
    scrollMain();
  }

  function fmtInline(text) {
    var e = esc(text);
    e = e.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
    e = e.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    return e;
  }

  function addFinal(content) {
    var div = document.createElement('div');
    div.className = 'final-card';
    div.innerHTML = '<div class="final-tag">✳ AGENT 完成</div>' +
      '<p>' + fmtInline(content || '（没有返回总结）') + '</p>' +
      (state.usedTools.length ? '<div class="final-tools">' + state.usedTools.map(function (t) { return '<span>' + esc(t) + '</span>'; }).join('') + '</div>' : '');
    els.trace.appendChild(div);
    scrollMain();
  }

  function addError(message) {
    var div = document.createElement('div');
    div.className = 'error-card';
    div.textContent = message;
    els.trace.appendChild(div);
    scrollMain();
  }

  /* ------------------------------------------------------------------ 弹层 */
  function openModal(html) {
    els.modal.innerHTML = html;
    els.modal.classList.add('show');
    els.modal.setAttribute('aria-hidden', 'false');
  }

  function closeModal() {
    els.modal.classList.remove('show');
    els.modal.setAttribute('aria-hidden', 'true');
    els.modal.innerHTML = '';
    state.cm = null;
  }

  function confirmDialog(title, body, okText) {
    return new Promise(function (resolve) {
      openModal(
        '<div class="modal-bg" data-close></div><div class="modal-panel">' +
        '<div class="modal-head"><h2>' + esc(title) + '</h2><button class="modal-close" data-close>×</button></div>' +
        '<p class="desc">' + esc(body) + '</p>' +
        '<div class="modal-actions"><button class="btn-danger" data-ok>' + esc(okText || '确定') + '</button>' +
        '<button class="btn-ghost" data-close>取消</button></div></div>'
      );
      els.modal.addEventListener('click', function handler(e) {
        if (e.target.closest('[data-ok]')) {
          els.modal.removeEventListener('click', handler);
          closeModal();
          resolve(true);
        } else if (e.target.closest('[data-close]')) {
          els.modal.removeEventListener('click', handler);
          closeModal();
          resolve(false);
        }
      });
    });
  }

  function openNoteModal() {
    openModal(
      '<div class="modal-bg" data-close></div><div class="modal-panel">' +
      '<div class="modal-head"><h2>新建笔记</h2><button class="modal-close" data-close>×</button></div>' +
      '<p class="desc">存进本地知识库，之后 Agent 可以搜到。</p>' +
      '<div class="field"><label>标题</label><input id="noteTitle" placeholder="例如：异常处理三条原则"></div>' +
      '<div class="field"><label>内容</label><textarea id="noteContent" placeholder="可以贴代码…"></textarea></div>' +
      '<div class="field"><label>标签（逗号分隔）</label><input id="noteTags" placeholder="Python, 易错"></div>' +
      '<div class="modal-actions"><button class="btn-primary" id="btnSaveNote">保存笔记</button>' +
      '<button class="btn-ghost" data-close>取消</button></div></div>'
    );
    $('#noteTitle').focus();
    $('#btnSaveNote').addEventListener('click', function () {
      var title = $('#noteTitle').value.trim();
      var content = $('#noteContent').value.trim();
      if (!title || !content) { toast('标题和内容不能为空', 'error'); return; }
      var tags = $('#noteTags').value.split(',').map(function (t) { return t.trim(); }).filter(Boolean);
      S.addNote({ title: title, content: content, tags: tags });
      closeModal();
      renderNotes();
      renderSide();
      toast('已保存到知识库');
    });
  }

  function openEditor() {
    openModal(
      '<div class="modal-bg" data-close></div><div class="modal-panel wide">' +
      '<div class="modal-head"><h2>我的作业 · main.py</h2><button class="modal-close" data-close>×</button></div>' +
      '<p class="desc">Agent 调用 <span class="tool-name">review_current_code</span> 时会读取这里的代码。也可以自己运行体检。</p>' +
      '<div class="code-host"><textarea id="codeArea"></textarea></div>' +
      '<div class="review-inline" id="reviewInline"></div>' +
      '<div class="modal-actions"><button class="btn-primary" id="btnRunReview">运行体检</button>' +
      '<button class="btn-ghost" id="btnLoadSample">载入示例</button>' +
      '<button class="btn-ghost" id="btnUploadCode">导入 .py</button>' +
      '<button class="btn-ghost" id="btnSaveCode">保存并关闭</button></div></div>'
    );
    state.cm = CodeMirror.fromTextArea($('#codeArea'), {
      mode: 'python',
      theme: 'studydesk',
      lineNumbers: true,
      indentUnit: 4,
      tabSize: 4,
      lineWrapping: false,
      autoCloseBrackets: true,
      matchBrackets: true,
      styleActiveLine: true
    });
    state.cm.setValue(state.code || '');
    setTimeout(function () { if (state.cm) state.cm.refresh(); }, 60);

    $('#btnLoadSample').addEventListener('click', function () {
      fetch('samples/buggy.py').then(function (r) { return r.text(); }).then(function (t) {
        state.cm.setValue(t);
        toast('已载入问题示例');
      });
    });
    $('#btnUploadCode').addEventListener('click', function () { els.codeFile.click(); });
    $('#btnSaveCode').addEventListener('click', function () {
      state.code = state.cm.getValue();
      closeModal();
      toast('代码已保存');
    });
    $('#btnRunReview').addEventListener('click', async function () {
      var btn = this;
      btn.disabled = true;
      btn.textContent = '体检中…';
      state.code = state.cm.getValue();
      var res = await reviewCode(state.code);
      btn.disabled = false;
      btn.textContent = '运行体检';
      var inline = $('#reviewInline');
      if (res.error) {
        inline.innerHTML = '<span style="color:#fb7185">' + esc(res.error) + '</span>';
        return;
      }
      S.addReview({
        score: res.score, grade: res.grade, coverage: res.coverage,
        issues: res.issues.length, high: res.issues.filter(function (i) { return i.severity === 'high'; }).length,
        failedTests: res.tests.filter(function (t) { return t.status === 'fail' || t.status === 'error'; }).length,
        testsTotal: res.tests.length,
        topIssues: res.issues.slice(0, 3).map(function (i) { return { line: i.line, title: i.title, severity: i.severity }; })
      });
      state.review = {
        score: res.score, grade: res.grade, coverage: res.coverage,
        issues: res.issues.length, high: res.issues.filter(function (i) { return i.severity === 'high'; }).length,
        failedTests: res.tests.filter(function (t) { return t.status === 'fail' || t.status === 'error'; }).length,
        testsTotal: res.tests.length,
        topIssues: res.issues.slice(0, 3)
      };
      renderSide();
      inline.innerHTML = '得分 <b>' + res.score + '</b> · 问题 <b>' + res.issues.length + '</b> · 覆盖率 <b>' + res.coverage.pct + '%</b>';
    });
  }

  /* ------------------------------------------------------------------ 提醒与通知 */
  function notify(title, body) {
    if (!('Notification' in window)) { toast(title + '：' + body); return; }
    if (Notification.permission === 'granted') {
      try {
        new Notification(title, { body: body, tag: 'studydesk' });
        return;
      } catch (e) {}
    }
    toast(title + '：' + body);
  }

  function checkDueReminders() {
    var now = Date.now();
    var changed = false;
    data.reminders.forEach(function (r) {
      if (!r.done && !r.notified && new Date(r.at).getTime() <= now) {
        r.notified = true;
        changed = true;
        notify('StudyDesk 提醒', r.topic);
      }
    });
    if (changed) {
      S.save();
      renderReminders();
      renderSide();
    }
  }

  async function requestNotifyPermission() {
    if (!('Notification' in window)) { toast('这个浏览器不支持通知', 'error'); return; }
    var p = await Notification.requestPermission();
    if (p === 'granted') {
      toast('通知已开启');
      renderReminders();
    } else {
      toast('没有拿到通知权限', 'error');
    }
  }

  /* ------------------------------------------------------------------ Agent */
  function systemPrompt() {
    var now = new Date();
    var weekday = '日一二三四五六'.charAt(now.getDay());
    var planText = '暂无';
    if (state.plan) {
      planText = state.plan.tasks.map(function (t) { return t.title + '(' + t.minutes + 'm)'; }).join('；');
    }
    var reviewText = '暂无';
    if (state.review) {
      reviewText = '得分 ' + reviewScore() + '，问题 ' + reviewIssueCount() + ' 个，覆盖率 ' + reviewCoverage() + '%';
    }
    return [
      '你是 StudyDesk 的学习 Agent，服务对象是一名大学生。',
      '你的任务不是聊天，而是把目标拆成可执行任务，并调用工具留下可以继续用的产物。',
      '',
      '当前时间：' + now.toLocaleString('zh-CN', { hour12: false }) + '（周' + weekday + '）',
      '知识库：' + S.getPacks().length + ' 个知识包，共 ' + data.notes.length + ' 张知识卡（内置 + 导入 + AI 通识）。',
      '当前计划：' + planText,
      '最近一次代码体检：' + reviewText,
      '',
      '你必须遵守：',
      '1. 先调用 search_notes 查已有知识（至少一次，query 从目标里提取；可以查两次）。',
      '2. 如果问题涉及通识/跨学科/新概念，而笔记不足以回答，调用 research_topic 让「AI 通识研究员」生成一张结构化知识卡（它会自动存进知识库）。',
      '3. 任何学习目标都要调用 create_plan，生成 3–6 个任务，每个任务带预计分钟数。',
      '4. 目标里出现「作业 / 代码 / 检查 / 体检」时，必须调用 review_current_code（它读取右侧编辑器里的代码）。',
      '5. 目标里出现「考试 / 今晚 / 明天 / 几点 / 提醒」时，必须调用 schedule_reminder。',
      '6. 得到值得复用的新结论时，调用 save_note 存进知识库；research_topic 已经保存的卡不要重复存。',
      '7. 最多 6 步；工具失败就说明原因并继续，不要卡住。',
      '8. 最终用中文 3–5 句总结：先讲结论，再讲下一步；不要复述工具 JSON，不要编造没有调用过的结果。',
      '',
      '风格：像一个靠谱的学习搭子，具体、不废话。'
    ].join('\n');
  }

  function toolContext() {
    return {
      getCode: function () { return state.code; },
      reviewCode: reviewCode,
      askResearcher: askResearcher,
      onPlan: function (plan) {
        state.plan = plan;
        renderSide();
        toast('计划已生成：' + plan.tasks.length + ' 项');
      },
      onReview: function (res) {
        state.review = {
          score: res.score, grade: res.grade, coverage: res.coverage,
          issues: res.issues.length, high: res.issues.filter(function (i) { return i.severity === 'high'; }).length,
          failedTests: res.tests.filter(function (t) { return t.status === 'fail' || t.status === 'error'; }).length,
        testsTotal: res.tests.length,
          topIssues: res.issues.slice(0, 3)
        };
        renderSide();
      },
      onNotes: function () { renderNotes(); renderSide(); },
      onReminders: function () { renderReminders(); renderSide(); }
    };
  }

  function setRunning(running) {
    state.running = running;
    els.btnRun.disabled = false;
    els.btnRun.classList.toggle('running', running);
    els.btnRun.querySelector('span').textContent = running ? '停止' : '开始执行';
    els.btnRun.querySelector('kbd').textContent = running ? 'Esc' : 'Ctrl ↵';
  }

  async function runAgent(goal) {
    if (state.running) return;
    goal = String(goal || '').trim();
    if (!goal) { toast('先写一个目标', 'error'); return; }
    if (!data.settings.key) {
      setView('settings');
      toast('先到设置里填 API Key', 'error');
      return;
    }
    state.controller = new AbortController();
    setRunning(true);
    resetTrace(goal);
    state.lastGoal = goal;
    data.lastGoal = goal;
    S.save();

    var provider = new WBRuntime.Provider(data.settings);
    var runtime = new WBRuntime.Runtime({
      provider: provider,
      tools: WBTools.create(toolContext()),
      maxSteps: 6,
      systemPrompt: systemPrompt(),
      onEvent: function (ev) {
        if (ev.type === 'assistant') addStep(ev);
        else if (ev.type === 'tool-start') updateToolStart(ev);
        else if (ev.type === 'tool-end') updateToolEnd(ev);
        else if (ev.type === 'final') addFinal(ev.content);
        else if (ev.type === 'error') { /* 由 catch 统一展示 */ }
      }
    });

    try {
      var res = await runtime.run(goal, {
        signal: state.controller.signal,
        getCode: function () { return state.code; },
        reviewCode: reviewCode,
        askResearcher: askResearcher,
        onPlan: function (plan) { state.plan = plan; renderSide(); toast('计划已生成：' + plan.tasks.length + ' 项'); },
        onReview: function (r) {
          state.review = {
            score: r.score, grade: r.grade, coverage: r.coverage,
            issues: r.issues.length, high: r.issues.filter(function (i) { return i.severity === 'high'; }).length,
            failedTests: r.tests.filter(function (t) { return t.status === 'fail' || t.status === 'error'; }).length,
            topIssues: r.issues.slice(0, 3)
          };
          renderSide();
        },
        onNotes: function () { renderNotes(); renderSide(); },
        onReminders: function () { renderReminders(); renderSide(); }
      });
      if (res.limited) addError('达到 6 步上限，Agent 先停在这里。可以继续追问，或把目标拆小一点。');
    } catch (err) {
      if (err && (err.name === 'AbortError' || String(err.message).indexOf('abort') !== -1)) {
        addError('已停止这次执行。');
      } else {
        var hint = 'Agent 执行失败：' + (err.message || err);
        if (String(err.message || '').indexOf('401') !== -1) hint += '\n\nKey 可能无效或没有权限；到设置里检查。';
        else if (String(err.message || '').indexOf('Failed to fetch') !== -1) hint += '\n\n网络或 CORS 问题；确认 Base URL 是 https://api.deepseek.com。';
        addError(hint);
      }
    } finally {
      setRunning(false);
      state.controller = null;
      renderSide();
    }
  }

  /* ------------------------------------------------------------------ 绑定 */
  function setView(name) {
    state.view = name;
    $$('.wb-nav-btn').forEach(function (b) { b.classList.toggle('active', b.dataset.view === name); });
    $$('.wb-view').forEach(function (v) { v.hidden = v.id !== 'view-' + name; });
    els.shell.classList.toggle('no-side', name !== 'workbench');
    if (name === 'notes') renderNotes();
    if (name === 'reminders') renderReminders();
    if (name === 'settings') fillSettings();
    els.main.scrollTop = 0;
  }

  function bind() {
    $$('.wb-nav-btn').forEach(function (b) {
      b.addEventListener('click', function () { setView(b.dataset.view); });
    });
    document.addEventListener('click', function (e) {
      var viewBtn = e.target.closest('[data-view]');
      if (viewBtn && !viewBtn.classList.contains('wb-nav-btn')) setView(viewBtn.dataset.view);
      if (e.target.closest('[data-close]')) closeModal();
    });

    els.btnRun.addEventListener('click', function () {
      if (state.running) {
        if (state.controller) state.controller.abort();
        return;
      }
      runAgent(els.goal.value);
    });
    els.btnTopSettings.addEventListener('click', function () { setView('settings'); });
    els.btnSaveSettings.addEventListener('click', saveSettings);
    els.btnTestModel.addEventListener('click', testConnection);

    $$('.preset').forEach(function (b) {
      b.addEventListener('click', function () {
        els.goal.value = PRESETS[b.dataset.preset] || '';
        els.goal.focus();
      });
    });

    els.goal.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        runAgent(els.goal.value);
      }
    });

    els.followup.addEventListener('submit', function (e) {
      e.preventDefault();
      var text = els.followInput.value.trim();
      if (!text) return;
      if (state.running) { toast('Agent 还在跑，先停一下', 'error'); return; }
      var goal = state.lastGoal ? ('继续上一个目标：' + state.lastGoal + '\n用户现在说：' + text) : text;
      els.followInput.value = '';
      runAgent(goal);
    });

    els.planBody.addEventListener('click', function (e) {
      var task = e.target.closest('[data-task]');
      if (!task || !state.plan) return;
      var idx = Number(task.dataset.task);
      var plan = S.toggleTask(state.plan.id, idx);
      if (plan) {
        state.plan = plan;
        renderPlan();
      }
    });

    els.btnOpenCode.addEventListener('click', openEditor);
    els.noteCard.addEventListener('click', function (e) {
      if (e.target.closest('[data-view]')) setView('notes');
    });

    els.notesSearch.addEventListener('input', renderNotes);
    els.btnNewNote.addEventListener('click', openNoteModal);
    els.packStrip.addEventListener('click', function (e) {
      var card = e.target.closest('[data-pack]');
      if (!card) return;
      state.packFilter = card.dataset.pack;
      renderNotes();
    });
    els.btnImportNotes.addEventListener('click', function () { els.notesFile.click(); });
    els.notesFile.addEventListener('change', function () {
      var files = Array.prototype.slice.call(this.files || []);
      if (files.length) importNotesFiles(files).catch(function (err) { toast('导入失败：' + err.message, 'error'); });
      this.value = '';
    });
    els.notesGrid.addEventListener('click', function (e) {
      var del = e.target.closest('[data-note-del]');
      if (!del) return;
      S.deleteNote(del.dataset.noteDel);
      renderNotes();
      renderSide();
      toast('笔记已删除');
    });

    els.reminderForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var topic = els.remTopic.value.trim();
      var when = els.remWhen.value;
      if (!topic || !when) { toast('主题和时间都要填', 'error'); return; }
      var at = new Date(when);
      if (isNaN(at)) { toast('时间格式不对', 'error'); return; }
      S.addReminder({ topic: topic, at: at });
      els.remTopic.value = '';
      renderReminders();
      renderSide();
      toast('提醒已添加：' + fmtDate(at));
    });
    els.reminderList.addEventListener('click', function (e) {
      var t = e.target.closest('[data-rem-toggle]');
      if (t) { S.toggleReminder(t.dataset.remToggle); renderReminders(); renderSide(); return; }
      var d = e.target.closest('[data-rem-del]');
      if (d) { S.deleteReminder(d.dataset.remDel); renderReminders(); renderSide(); }
    });
    els.btnNotifyPerm.addEventListener('click', requestNotifyPermission);
    els.btnTestNotify.addEventListener('click', function () { notify('StudyDesk 测试通知', '如果你看到这条，提醒功能正常。'); });

    els.btnExport.addEventListener('click', function () {
      download(S.exportData(), 'studydesk-backup-' + new Date().toISOString().slice(0, 10) + '.json');
      toast('备份已导出');
    });
    els.btnImport.addEventListener('click', function () { els.importFile.click(); });
    els.importFile.addEventListener('change', function () {
      var f = this.files && this.files[0];
      if (!f) return;
      var reader = new FileReader();
      reader.onload = function () {
        try {
          S.importData(String(reader.result));
          toast('备份已导入，正在刷新…');
          setTimeout(function () { location.reload(); }, 500);
        } catch (err) { toast('导入失败：' + err.message, 'error'); }
      };
      reader.readAsText(f);
      this.value = '';
    });
    els.btnClearData.addEventListener('click', async function () {
      var ok = await confirmDialog('清空全部数据？', '笔记、计划、提醒、体检记录都会删除，API Key 也会清空。这个操作不能撤销。', '清空并刷新');
      if (!ok) return;
      S.clearAll();
      location.reload();
    });

    els.codeFile.addEventListener('change', function () {
      var f = this.files && this.files[0];
      if (!f || !state.cm) return;
      var reader = new FileReader();
      reader.onload = function () { state.cm.setValue(String(reader.result || '')); toast('已导入 ' + f.name); };
      reader.readAsText(f);
      this.value = '';
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (els.modal.classList.contains('show')) closeModal();
        if (state.running && state.controller) state.controller.abort();
      }
    });
  }

  /* ------------------------------------------------------------------ 初始化 */
  function init() {
    els = {
      shell: $('.wb-shell'),
      main: $('.wb-main'),
      goal: $('#goalInput'),
      btnRun: $('#btnRun'),
      followup: $('#followup'),
      followInput: $('#followInput'),
      trace: $('#trace'),
      modelChip: $('#modelChip'),
      modelChipText: $('#modelChipText'),
      btnTopSettings: $('#btnTopSettings'),
      navNotes: $('#navNotes'),
      navRems: $('#navRems'),
      planBody: $('#planBody'),
      planTotal: $('#planTotal'),
      reviewBody: $('#reviewBody'),
      noteBody: $('#noteBody'),
      remBody: $('#remBody'),
      btnOpenCode: $('#btnOpenCode'),
      noteCard: $('#noteCard'),
      notesSearch: $('#notesSearch'),
      packStrip: $('#packStrip'),
      btnImportNotes: $('#btnImportNotes'),
      notesFile: $('#notesFile'),
      notesCount: $('#notesCount'),
      notesGrid: $('#notesGrid'),
      btnNewNote: $('#btnNewNote'),
      reminderForm: $('#reminderForm'),
      remTopic: $('#remTopic'),
      remWhen: $('#remWhen'),
      reminderList: $('#reminderList'),
      btnNotifyPerm: $('#btnNotifyPerm'),
      btnTestNotify: $('#btnTestNotify'),
      setBase: $('#setBase'),
      setModel: $('#setModel'),
      setKey: $('#setKey'),
      setThinkOff: $('#setThinkOff'),
      btnSaveSettings: $('#btnSaveSettings'),
      btnTestModel: $('#btnTestModel'),
      settingsStatus: $('#settingsStatus'),
      btnExport: $('#btnExport'),
      btnImport: $('#btnImport'),
      btnClearData: $('#btnClearData'),
      modal: $('#modal'),
      toast: $('#toast'),
      importFile: $('#importFile'),
      codeFile: $('#codeFile')
    };

    bind();
    if (state.lastGoal) els.goal.value = state.lastGoal;
    fillSettings();
    renderSide();
    renderNotes();
    renderReminders();
    els.remWhen.value = localDatetimeValue(new Date(Date.now() + 3600 * 1000));

    fetch('samples/buggy.py')
      .then(function (r) { return r.text(); })
      .then(function (t) { if (!state.code) state.code = t; })
      .catch(function () {});

    setTimeout(function () { ensurePy().catch(function () {}); }, 1400);
    setInterval(checkDueReminders, 15000);
    renderChip();

    if ('serviceWorker' in navigator && /^https?:/.test(location.protocol)) {
      navigator.serviceWorker.register('./sw.js').catch(function () {});
    }
  }

  init();
})();
