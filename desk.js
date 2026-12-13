/*!
 * StudyDesk · desk.js
 * 左对话、右工作区。代码体检是工作区里的一个页，不是另一个程序。
 */
(function () {
  'use strict';

  var S = window.WBStore;
  S.init();
  var data = S.get();

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  var state = {
    running: false,
    controller: null,
    code: '',
    cm: null,
    pyPromise: null,
    pyStatus: 'idle',
    plan: S.activePlan(),
    review: data.reviews[0] || null,
    lastGoal: data.lastGoal || '',
    tab: 'plan',
    messages: [],
    actionEls: {},
    missed: false,
    theme: localStorage.getItem('studydesk.theme') || 'light',
    kFilter: 'all',
    recent: []
  };

  var els = {};

  var PRESETS = {
    exam: '明天下午考 Python，帮我复习可变默认参数和异常处理，并检查我写的作业。',
    code: '帮我检查一下作业，指出最可能扣分的 2 个地方，并给 3 个测试建议。',
    broad: '用通俗的话解释 Transformer 的注意力机制，给我一个 30 分钟复习提纲；如果知识库不够，就生成一张通识知识卡。'
  };

  var TOOL_META = {
    search_notes: { icon: '🔎', name: '查知识库' },
    research_topic: { icon: '🧠', name: '生成知识卡' },
    create_plan: { icon: '🗂', name: '更新计划' },
    review_current_code: { icon: '🧪', name: '运行代码体检' },
    save_note: { icon: '📝', name: '写入知识库' },
    schedule_reminder: { icon: '⏰', name: '安排提醒' },
    get_current_time: { icon: '🕒', name: '读取时间' }
  };

  /* ------------------------------------------------------------------ 基础 */
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtInline(text) {
    var e = esc(text);
    e = e.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
    e = e.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    return e;
  }

  function toast(msg, tone) {
    els.toast.textContent = msg;
    els.toast.className = 'toast show' + (tone === 'error' ? ' error' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { els.toast.className = 'toast'; }, 2400);
  }

  function fmtDate(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return '—';
    return d.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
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

  function scrollChat() {
    els.chatScroll.scrollTop = els.chatScroll.scrollHeight;
  }

  /* ------------------------------------------------------------------ 主题 */
  function applyTheme(theme) {
    state.theme = theme;
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('studydesk.theme', theme);
    els.btnTheme.textContent = theme === 'dark' ? '☀' : '☾';
    els.btnTheme.title = theme === 'dark' ? '切到浅色' : '切到深色';
    if (state.cm) state.cm.setOption('theme', theme === 'dark' ? 'desk-dark' : 'desk-light');
  }

  /* ------------------------------------------------------------------ 视图 */
  function setTab(name) {
    state.tab = name;
    $$('.space-tab').forEach(function (b) { b.classList.toggle('active', b.dataset.tab === name); });
    $$('.panel').forEach(function (p) { p.classList.toggle('active', p.id === 'panel-' + name); });
    if (name === 'code' && state.cm) setTimeout(function () { state.cm.refresh(); }, 20);
    if (name === 'knowledge') renderKnowledge();
    if (name === 'reminders') renderReminders();
  }

  function showWelcome(show) {
    els.welcome.hidden = !show;
    els.messages.hidden = show;
  }

  function clearMessages() {
    state.messages = [];
    state.actionEls = {};
    els.messages.innerHTML = '';
    showWelcome(true);
    els.chatScroll.scrollTop = 0;
  }

  function addUserMessage(text) {
    showWelcome(false);
    var div = document.createElement('div');
    div.className = 'msg user';
    div.innerHTML = '<div class="bubble">' + esc(text) + '</div>';
    els.messages.appendChild(div);
    state.messages.push({ role: 'user', text: text });
    scrollChat();
  }

  function addAgentStep(ev) {
    showWelcome(false);
    var div = document.createElement('div');
    div.className = 'msg agent';
    div.innerHTML = '<div class="avatar">✳</div><div class="body"></div>';
    var body = div.querySelector('.body');
    if (ev.content) {
      var p = document.createElement('p');
      p.className = 'text';
      p.textContent = ev.content;
      body.appendChild(p);
    }
    (ev.calls || []).forEach(function (call) {
      var meta = TOOL_META[call.name] || { icon: '•', name: call.name };
      var row = document.createElement('button');
      row.className = 'action';
      row.type = 'button';
      row.dataset.call = call.id;
      row.innerHTML =
        '<span class="action-ic">' + meta.icon + '</span>' +
        '<span class="action-name">' + esc(meta.name) + '</span>' +
        '<span class="action-sum">' + esc(argSummary(call.name, call.args)) + '</span>' +
        '<span class="action-state">执行中</span>' +
        '<span class="action-chev">›</span>';
      var detail = document.createElement('div');
      detail.className = 'action-detail';
      detail.dataset.detail = call.id;
      detail.hidden = true;
      detail.textContent = '参数：' + JSON.stringify(call.args || {}, null, 2);
      body.appendChild(row);
      body.appendChild(detail);
      state.actionEls[call.id] = { row: row, detail: detail };
    });
    els.messages.appendChild(div);
    scrollChat();
  }

  function updateActionStart(ev) {
    var a = state.actionEls[ev.id];
    if (!a) return;
    a.row.querySelector('.action-sum').textContent = argSummary(ev.name, ev.args);
    a.detail.textContent = '参数：' + JSON.stringify(ev.args || {}, null, 2) + '\n\n执行中…';
  }

  function updateActionEnd(ev) {
    var a = state.actionEls[ev.id];
    if (!a) return;
    var st = a.row.querySelector('.action-state');
    if (ev.status === 'error') {
      st.className = 'action-state error';
      st.textContent = '失败';
      a.row.querySelector('.action-sum').textContent = ev.error || '执行失败';
    } else {
      st.className = 'action-state done';
      st.textContent = ev.ms > 900 ? (ev.ms / 1000).toFixed(1) + 's' : '完成';
      a.row.querySelector('.action-sum').textContent = summarize(ev.name, ev.result);
    }
    a.detail.textContent = '参数：' + JSON.stringify(ev.args || {}, null, 2) + '\n\n结果：' + JSON.stringify(ev.result || { error: ev.error }, null, 2);
  }

  function argSummary(name, args) {
    args = args || {};
    if (name === 'search_notes') return args.query || '检索';
    if (name === 'research_topic') return args.topic || '生成知识卡';
    if (name === 'create_plan') return (args.tasks || []).length + ' 个任务';
    if (name === 'review_current_code') return '当前 main.py';
    if (name === 'save_note') return args.title || '写入笔记';
    if (name === 'schedule_reminder') return (args.topic || '') + ' · ' + (args.when || '');
    if (name === 'get_current_time') return '当前时间';
    return '';
  }

  function summarize(name, result) {
    if (!result) return '完成';
    if (name === 'search_notes') return '找到 ' + (result.results || []).length + ' 条';
    if (name === 'research_topic') return '《' + (result.title || '知识卡') + '》已入库';
    if (name === 'create_plan') return (result.tasks || []).length + ' 项 / ' + (result.totalMinutes || 0) + ' 分钟';
    if (name === 'review_current_code') return result.score + ' 分 / ' + result.issues + ' 问题 / ' + result.coverage + '% 覆盖';
    if (name === 'save_note') return '已写入《' + (result.title || '') + '》';
    if (name === 'schedule_reminder') return (result.human || result.at || '') + ' · ' + (result.topic || '');
    if (name === 'get_current_time') return result.local || '';
    return '完成';
  }

  function addAnswer(content) {
    showWelcome(false);
    var div = document.createElement('div');
    div.className = 'answer';
    div.innerHTML = fmtInline(content || '（Agent 没有返回总结）');
    els.messages.appendChild(div);
    state.messages.push({ role: 'assistant', text: content });
    scrollChat();
  }

  function addError(message) {
    showWelcome(false);
    var div = document.createElement('div');
    div.className = 'error-msg';
    div.textContent = message;
    els.messages.appendChild(div);
    scrollChat();
  }

  /* ------------------------------------------------------------------ 计划 */
  function renderPlan() {
    var plan = state.plan;
    if (!plan) {
      els.planEmpty.hidden = false;
      els.planContent.hidden = true;
      els.planTotal.textContent = '—';
      return;
    }
    els.planEmpty.hidden = true;
    els.planContent.hidden = false;
    var done = plan.tasks.filter(function (t) { return t.done; }).length;
    var total = plan.tasks.reduce(function (a, t) { return a + t.minutes; }, 0);
    var pct = plan.tasks.length ? Math.round(done / plan.tasks.length * 100) : 0;
    els.planTotal.textContent = total + ' min';
    els.planBar.style.width = pct + '%';
    els.planMeta.textContent = done + ' / ' + plan.tasks.length + ' 完成 · 共 ' + total + ' 分钟';
    els.planTasks.innerHTML = plan.tasks.map(function (t, i) {
      return '<label class="plan-task ' + (t.done ? 'done' : '') + '" data-task="' + i + '">' +
        '<input type="checkbox" data-check="' + i + '"' + (t.done ? ' checked' : '') + '>' +
        '<span>' + esc(t.title) + '</span><em>' + t.minutes + 'm</em></label>';
    }).join('');
  }

  /* ------------------------------------------------------------------ 代码 */
  function setEngine(status) {
    state.pyStatus = status;
    if (status === 'loading') { els.engineState.textContent = '引擎加载中…'; els.engineState.className = 'engine-pill'; }
    else if (status === 'ready') { els.engineState.textContent = '引擎就绪'; els.engineState.className = 'engine-pill ready'; }
    else if (status === 'error') { els.engineState.textContent = '引擎不可用'; els.engineState.className = 'engine-pill error'; }
  }

  function ensurePy() {
    if (state.pyPromise) return state.pyPromise;
    setEngine('loading');
    var sources = [
      'https://cdn.npmmirror.com/packages/pyodide/0.28.0/files/',
      './pyodide/'
    ];
    state.pyPromise = (async function () {
      var py = null, last = null;
      for (var i = 0; i < sources.length; i++) {
        try { py = await loadPyodide({ indexURL: sources[i] }); break; } catch (e) { last = e; }
      }
      if (!py) throw last || new Error('Pyodide 加载失败');
      var analyzer = await (await fetch('analyzer.py')).text();
      py.runPython(analyzer);
      setEngine('ready');
      return py;
    })().catch(function (err) {
      setEngine('error');
      state.pyPromise = null;
      throw err;
    });
    return state.pyPromise;
  }

  async function reviewCode(code) {
    if (!code || !String(code).trim()) return { error: '代码是空的' };
    try {
      var py = await ensurePy();
      py.globals.set('SRC_CODE', String(code));
      return JSON.parse(py.runPython('analyze(SRC_CODE)'));
    } catch (err) {
      return { error: '体检失败：' + (err.message || err) };
    }
  }

  function reviewScore() { return state.review ? Number(state.review.score) || 0 : 0; }
  function reviewCoverage() {
    if (!state.review || state.review.coverage == null) return 0;
    return typeof state.review.coverage === 'number' ? state.review.coverage : Number(state.review.coverage.pct) || 0;
  }
  function reviewIssues() {
    if (!state.review) return 0;
    return Array.isArray(state.review.issues) ? state.review.issues.length : Number(state.review.issues) || 0;
  }
  function reviewTopIssues() {
    if (!state.review) return [];
    if (Array.isArray(state.review.topIssues)) return state.review.topIssues;
    if (Array.isArray(state.review.issues)) return state.review.issues.slice(0, 6);
    return [];
  }

  function renderCodeResult() {
    var rv = state.review;
    if (!rv) {
      els.codeResult.innerHTML = '<div class="result-empty">点「运行体检」，或让 Agent 检查作业。</div>';
      els.issueList.innerHTML = '';
      return;
    }
    var score = reviewScore();
    var cls = score >= 75 ? 'high' : score >= 60 ? 'mid' : 'low';
    var cov = reviewCoverage();
    var testsTotal = Number(rv.testsTotal) || 0;
    var failed = Number(rv.failedTests) || 0;
    var testText = testsTotal ? (failed ? failed + ' 项失败' : testsTotal + ' 项通过') : '未运行测试';
    els.codeResult.innerHTML =
      '<div class="result-row">' +
        '<div class="result-score ' + cls + '">' + score + '</div>' +
        '<div class="result-meta"><b>' + reviewIssues() + '</b> 个问题 · 覆盖率 <b>' + cov + '%</b> · ' + testText + '<br>' + esc(rv.grade || '') + '</div>' +
        '<div class="result-actions"><button class="btn-ghost sm" id="btnMarkMissed" type="button">' + (state.missed ? '取消标黄' : '标出未覆盖行') + '</button></div>' +
      '</div>';
    els.issueList.innerHTML = reviewTopIssues().map(function (i) {
      return '<div class="issue-item ' + (i.severity === 'high' ? '' : 'low') + '" data-line="' + i.line + '"><i></i><b>L' + i.line + '</b><span>' + esc(i.title) + '</span></div>';
    }).join('');
    var btn = $('#btnMarkMissed');
    if (btn) btn.addEventListener('click', toggleMissed);
    $$('.issue-item', els.issueList).forEach(function (it) {
      it.addEventListener('click', function () { jumpToLine(Number(it.dataset.line)); });
    });
  }

  function toggleMissed() {
    state.missed = !state.missed;
    var missed = state.review && state.review.coverage && state.review.coverage.missed;
    if (!state.cm) return;
    for (var i = 0; i < state.cm.lineCount(); i++) state.cm.removeLineClass(i, 'background', 'line-miss');
    if (state.missed && Array.isArray(missed)) {
      missed.forEach(function (ln) {
        if (ln > 0 && ln <= state.cm.lineCount()) state.cm.addLineClass(ln - 1, 'background', 'line-miss');
      });
    }
    renderCodeResult();
  }

  function jumpToLine(line) {
    if (!state.cm) return;
    setTab('code');
    state.cm.setCursor({ line: Math.max(0, line - 1), ch: 0 });
    state.cm.scrollIntoView({ line: Math.max(0, line - 1), ch: 0 }, 120);
    state.cm.focus();
  }

  async function runReview() {
    var code = state.code;
    if (!code || !code.trim()) { toast('先写一点代码，或载入示例', 'error'); return; }
    var btn = els.btnRunReview;
    btn.disabled = true;
    btn.textContent = '体检中…';
    var res = await reviewCode(code);
    btn.disabled = false;
    btn.textContent = '运行体检';
    if (res.error) { toast(res.error, 'error'); return; }
    var rv = {
      score: res.score, grade: res.grade, coverage: res.coverage,
      issues: res.issues.length, high: res.issues.filter(function (i) { return i.severity === 'high'; }).length,
      failedTests: res.tests.filter(function (t) { return t.status === 'fail' || t.status === 'error'; }).length,
      testsTotal: res.tests.length,
      topIssues: res.issues.slice(0, 6)
    };
    S.addReview(rv);
    state.review = rv;
    state.missed = false;
    renderCodeResult();
    setTab('code');
  }

  function initCodeEditor() {
    state.cm = CodeMirror.fromTextArea($('#codeArea'), {
      mode: 'python',
      theme: state.theme === 'dark' ? 'desk-dark' : 'desk-light',
      lineNumbers: true,
      indentUnit: 4,
      tabSize: 4,
      lineWrapping: false,
      autoCloseBrackets: true,
      matchBrackets: true,
      styleActiveLine: true
    });
    state.cm.on('change', function () { state.code = state.cm.getValue(); });
    fetch('samples/buggy.py').then(function (r) { return r.text(); }).then(function (t) {
      if (!state.code) {
        state.code = t;
        state.cm.setValue(t);
      }
    }).catch(function () {});
  }

  /* ------------------------------------------------------------------ 知识 */
  function sourceClass(src) {
    if (src === '内置') return 'builtin';
    if (src === 'AI 通识') return 'ai';
    if (src === '导入') return 'imported';
    return '';
  }

  function kCard(note) {
    return '<article class="k-card" data-note="' + esc(note.id) + '">' +
      '<h4>' + esc(note.title) + '</h4>' +
      '<p>' + esc(note.content.replace(/\n/g, ' ')) + '</p>' +
      '<div class="k-foot"><span class="k-src ' + sourceClass(note.source) + '">' + esc(note.source || '我的笔记') + '</span>' +
      '<span class="k-tags">' + esc((note.tags || []).slice(0, 2).join(' · ')) + '</span></div>' +
    '</article>';
  }

  function relevantNotes(query) {
    if (query && query.trim()) {
      var hit = S.searchNotes(query);
      if (hit.length) return hit.slice(0, 5);
    }
    return data.notes.slice(0, 5);
  }

  function renderKnowledge() {
    var q = els.knowledgeSearch.value.trim() || state.lastGoal;
    var list = relevantNotes(q);
    els.kTotal.textContent = data.notes.length;
    els.knowledgeList.innerHTML = list.map(kCard).join('') +
      '<div class="k-more">共 ' + data.notes.length + ' 张，点右上角查看全部</div>';
    $$('.k-card', els.knowledgeList).forEach(function (card) {
      card.addEventListener('click', function () { openNoteDetail(card.dataset.note); });
    });
  }

  function packCounts() {
    var c = {};
    data.notes.forEach(function (n) { c[n.pack || 'notes'] = (c[n.pack || 'notes'] || 0) + 1; });
    return c;
  }

  function packName(id) {
    var p = S.getPacks().filter(function (x) { return x.id === id; })[0];
    if (p) return p.title;
    if (id === 'notes') return '我的笔记';
    if (id === 'imported') return '导入资料';
    if (id === 'researcher') return 'AI 通识';
    return '未分类';
  }

  function renderKOverlay() {
    var q = ($('#kSearch') ? $('#kSearch').value : '').trim().toLowerCase();
    var counts = packCounts();
    var html = '<button class="pack-card ' + (state.kFilter === 'all' ? 'active' : '') + '" data-kpack="all"><b>全部</b><span>' + data.notes.length + ' 张</span></button>';
    S.getPacks().forEach(function (p) {
      if (!counts[p.id]) return;
      html += '<button class="pack-card ' + (state.kFilter === p.id ? 'active' : '') + '" data-kpack="' + esc(p.id) + '" style="--pk:' + esc(p.color) + '"><b>' + esc(p.title) + '</b><span>' + counts[p.id] + ' 张</span></button>';
    });
    var mine = (counts.notes || 0) + (counts.imported || 0);
    if (mine) html += '<button class="pack-card ' + (state.kFilter === 'mine' ? 'active' : '') + '" data-kpack="mine" style="--pk:#94a3b8"><b>我的资料</b><span>' + mine + ' 张</span></button>';
    if (counts.researcher) html += '<button class="pack-card ' + (state.kFilter === 'researcher' ? 'active' : '') + '" data-kpack="researcher" style="--pk:#7dd3fc"><b>AI 通识</b><span>' + counts.researcher + ' 张</span></button>';
    $('#kPacks').innerHTML = html;

    var list = data.notes.filter(function (n) {
      if (state.kFilter === 'mine') { if (n.pack !== 'notes' && n.pack !== 'imported') return false; }
      else if (state.kFilter !== 'all' && n.pack !== state.kFilter) return false;
      if (!q) return true;
      return (n.title + ' ' + n.content + ' ' + (n.tags || []).join(' ')).toLowerCase().indexOf(q) !== -1;
    });
    $('#kCount').textContent = list.length + ' 张';
    $('#kGrid').innerHTML = list.map(kCard).join('') || '<div class="empty-state" style="grid-column:1/-1">没有匹配的知识卡。</div>';
    $$('#kGrid .k-card').forEach(function (card) {
      card.addEventListener('click', function () { openNoteDetail(card.dataset.note); });
    });
  }

  function openKnowledge() {
    openSheet(
      '<div class="sheet-head"><div><h2>知识库</h2><p>8 个知识包 + 你的资料 + AI 通识卡；共 ' + data.notes.length + ' 张。</p></div>' +
      '<button class="sheet-close" data-close type="button">×</button></div>' +
      '<div class="sheet-body">' +
      '<div class="k-sheet-tools"><input class="search-input" id="kSearch" type="search" placeholder="搜索标题 / 内容 / 标签">' +
      '<button class="btn-ghost sm" id="kImport" type="button">导入资料</button></div>' +
      '<div class="pack-strip" id="kPacks"></div>' +
      '<p class="muted-note" id="kCount" style="margin:0 0 8px"></p>' +
      '<div class="k-grid" id="kGrid"></div></div>'
    );
    $('#kSearch').addEventListener('input', renderKOverlay);
    $('#kImport').addEventListener('click', function () { els.notesFile.click(); });
    $('#kPacks').addEventListener('click', function (e) {
      var b = e.target.closest('[data-kpack]');
      if (!b) return;
      state.kFilter = b.dataset.kpack;
      renderKOverlay();
    });
    renderKOverlay();
  }

  function openNoteDetail(id) {
    var n = data.notes.filter(function (x) { return x.id === id; })[0];
    if (!n) return;
    openSheet(
      '<div class="sheet-head"><div><h2>' + esc(n.title) + '</h2><p>' + esc(n.source || '我的笔记') + ' · ' + esc((n.tags || []).join(' / ')) + '</p></div>' +
      '<button class="sheet-close" data-close type="button">×</button></div>' +
      '<div class="sheet-body"><p style="white-space:pre-wrap;font-size:12.5px;line-height:1.8;color:var(--ink-2);margin:0">' + esc(n.content) + '</p></div>'
    );
  }

  function readFileText(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result || '')); };
      r.onerror = reject;
      r.readAsText(file);
    });
  }

  async function importNotes(files) {
    var added = 0, skipped = 0;
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      if (f.size > 2 * 1024 * 1024) { skipped++; continue; }
      var text = await readFileText(f);
      var base = f.name.replace(/\.[^.]+$/, '');
      if (/\.json$/i.test(f.name)) {
        var parsed;
        try { parsed = JSON.parse(text); } catch (e) { skipped++; continue; }
        (Array.isArray(parsed) ? parsed : (parsed.notes || [])).forEach(function (n) {
          if (!n || !n.content) return;
          S.addNote({ title: n.title || base, content: n.content, tags: n.tags || ['导入'], pack: 'imported', source: '导入' });
          added++;
        });
      } else {
        var sections = text.split(/\n(?=#{1,3}\s+)/).filter(function (s) { return s.trim(); });
        if (sections.length > 1) {
          sections.forEach(function (sec) {
            var lines = sec.split('\n');
            S.addNote({
              title: lines[0].replace(/^#{1,3}\s*/, '').trim() || base,
              content: lines.slice(1).join('\n').trim() || sec,
              tags: ['导入'], pack: 'imported', source: '导入'
            });
            added++;
          });
        } else {
          for (var p = 0; p < text.length; p += 5500) {
            S.addNote({
              title: text.length > 5500 ? base + '（' + (Math.floor(p / 5500) + 1) + '）' : base,
              content: text.slice(p, p + 5500),
              tags: ['导入'], pack: 'imported', source: '导入'
            });
            added++;
          }
        }
      }
    }
    renderKnowledge();
    if ($('#kGrid')) renderKOverlay();
    toast(added ? '已导入 ' + added + ' 张知识卡' : '没有可导入的内容', added ? '' : 'error');
  }

  /* ------------------------------------------------------------------ 提醒 */
  function notify(title, body) {
    if (!('Notification' in window)) { toast(title + '：' + body); return; }
    if (Notification.permission === 'granted') {
      try { new Notification(title, { body: body, tag: 'studydesk' }); return; } catch (e) {}
    }
    toast(title + '：' + body);
  }

  function renderReminders() {
    var list = data.reminders.slice().sort(function (a, b) {
      if (!!a.done !== !!b.done) return a.done ? 1 : -1;
      return new Date(a.at) - new Date(b.at);
    });
    els.reminderList.innerHTML = list.length ? list.map(function (r) {
      return '<div class="reminder-item ' + (r.done ? 'done' : '') + '">' +
        '<time>' + esc(fmtDate(r.at)) + '</time>' +
        '<span class="topic">' + esc(r.topic) + '</span>' +
        '<button data-rem-toggle="' + esc(r.id) + '">' + (r.done ? '撤销' : '完成') + '</button>' +
        '<button data-rem-del="' + esc(r.id) + '">删除</button></div>';
    }).join('') : '<div class="empty-state" style="padding:20px"><p>还没有提醒。</p><small>Agent 或上面的表单都可以创建。</small></div>';
  }

  function checkDue() {
    var now = Date.now(), changed = false;
    data.reminders.forEach(function (r) {
      if (!r.done && !r.notified && new Date(r.at).getTime() <= now) {
        r.notified = true;
        changed = true;
        notify('StudyDesk 提醒', r.topic);
      }
    });
    if (changed) { S.save(); renderReminders(); }
  }

  async function askPermission() {
    if (!('Notification' in window)) { toast('这个浏览器不支持通知', 'error'); return; }
    var p = await Notification.requestPermission();
    toast(p === 'granted' ? '通知已开启' : '没有拿到通知权限', p === 'granted' ? '' : 'error');
  }

  /* ------------------------------------------------------------------ 设置 */
  function openSettings() {
    openSheet(
      '<div class="sheet-head"><div><h2>设置</h2><p>Key 只保存在本机浏览器；代码体检不上传代码。</p></div>' +
      '<button class="sheet-close" data-close type="button">×</button></div>' +
      '<div class="sheet-body">' +
      '<div class="settings-form">' +
      '<div class="field"><label>Base URL</label><input id="setBase" type="text" placeholder="https://api.deepseek.com"></div>' +
      '<div class="field"><label>模型 / Endpoint</label><input id="setModel" type="text" placeholder="deepseek-v4-flash"></div>' +
      '<div class="field full"><label>API Key</label><input id="setKey" type="password" placeholder="sk-..."></div>' +
      '</div>' +
      '<label class="check-row"><input id="setThinkOff" type="checkbox"> 关闭思考（DeepSeek V4 更快出正文）</label>' +
      '<p class="settings-status" id="settingsStatus"></p>' +
      '<div class="settings-data"><button class="btn-primary sm" id="btnSaveSettings" type="button">保存</button>' +
      '<button class="btn-ghost sm" id="btnTestModel" type="button">测试连接</button>' +
      '<button class="btn-ghost sm" id="btnExport" type="button">导出备份</button>' +
      '<button class="btn-ghost sm" id="btnImport" type="button">导入备份</button>' +
      '<button class="btn-ghost sm" id="btnClear" type="button" style="color:var(--rose)">清空数据</button></div>' +
      '<p class="muted-note">快捷键：Enter 发送，Shift + Enter 换行；Esc 关闭弹层。聊天不会上传；Agent 会把目标、工具参数和结果发给模型。</p>' +
      '</div>'
    );
    $('#setBase').value = data.settings.base || '';
    $('#setModel').value = data.settings.model || '';
    $('#setKey').value = data.settings.key || '';
    $('#setThinkOff').checked = data.settings.thinkOff !== false;
    $('#btnSaveSettings').addEventListener('click', saveSettings);
    $('#btnTestModel').addEventListener('click', testModel);
    $('#btnExport').addEventListener('click', function () {
      download(S.exportData(), 'studydesk-backup-' + new Date().toISOString().slice(0, 10) + '.json');
      toast('备份已导出');
    });
    $('#btnImport').addEventListener('click', function () { els.importFile.click(); });
    $('#btnClear').addEventListener('click', async function () {
      if (!confirm('清空全部数据？笔记、计划、提醒、体检记录和 Key 都会删除，不能撤销。')) return;
      S.clearAll();
      location.reload();
    });
  }

  function saveSettings() {
    var base = $('#setBase').value.trim().replace(/\/+$/, '');
    var model = $('#setModel').value.trim();
    if (!base || !model) { toast('Base URL 和模型不能为空', 'error'); return; }
    S.updateSettings({ base: base, model: model, key: $('#setKey').value.trim(), thinkOff: $('#setThinkOff').checked });
    renderWelcomeMeta();
    toast('设置已保存');
    closeSheet();
  }

  async function testModel() {
    var provider = new WBRuntime.Provider({
      base: $('#setBase').value.trim().replace(/\/+$/, ''),
      model: $('#setModel').value.trim(),
      key: $('#setKey').value.trim(),
      thinkOff: $('#setThinkOff').checked
    });
    if (!provider.base || !provider.model || !provider.key) { $('#settingsStatus').textContent = '先把三项填完。'; return; }
    $('#settingsStatus').textContent = '连接中…';
    var ctrl = new AbortController();
    var t = setTimeout(function () { ctrl.abort(); }, 30000);
    try {
      var r = await provider.chat([{ role: 'user', content: '只回复 ok，两个字。' }], [], ctrl.signal);
      $('#settingsStatus').textContent = '连接成功：' + (r.message.content || '（空）').slice(0, 60);
    } catch (err) {
      $('#settingsStatus').textContent = '连接失败：' + (err.message || err);
    } finally { clearTimeout(t); }
  }

  function renderWelcomeMeta() {
    els.welcomeModel.textContent = data.settings.key ? ('模型 ' + data.settings.model) : '未配置 Key · 点右上角设置';
  }

  /* ------------------------------------------------------------------ 弹层 */
  function openSheet(html) {
    els.sheet.innerHTML = html;
    els.overlay.hidden = false;
  }

  function closeSheet() {
    els.overlay.hidden = true;
    els.sheet.innerHTML = '';
  }

  function bindSheet() {
    els.overlay.addEventListener('click', function (e) {
      if (e.target === els.overlay || e.target.closest('[data-close]')) closeSheet();
    });
  }

  /* ------------------------------------------------------------------ Agent */
  function systemPrompt() {
    var now = new Date();
    var planText = state.plan ? state.plan.tasks.map(function (t) { return t.title + '(' + t.minutes + 'm)'; }).join('；') : '暂无';
    var reviewText = state.review ? ('得分 ' + reviewScore() + '，问题 ' + reviewIssues() + '，覆盖率 ' + reviewCoverage() + '%') : '暂无';
    return [
      '你是 StudyDesk 的学习 Agent，服务对象是一名大学生。',
      '你的任务不是聊天，而是把目标拆成可执行任务，并调用工具留下可继续用的产物。',
      '',
      '当前时间：' + now.toLocaleString('zh-CN', { hour12: false }),
      '知识库：' + S.getPacks().length + ' 个包，共 ' + data.notes.length + ' 张知识卡。',
      '当前计划：' + planText,
      '最近一次代码体检：' + reviewText,
      '',
      '必须遵守：',
      '1. 先 search_notes 查已有知识（至少一次，可以查两次）。如果找到 2 条以上直接相关的卡，不要调用 research_topic；只有明显不足或新概念才研究。',
      '2. 通识/跨学科/新概念且笔记不足时，调用 research_topic 生成知识卡（自动入库）。',
      '3. 任何学习目标都要 create_plan（3–6 个任务，每个带分钟数）。',
      '4. 提到作业/代码/检查/体检时，必须 review_current_code（读取右侧代码页）。',
      '5. 提到考试/今晚/明天/几点/提醒时，必须 schedule_reminder；最多安排 1 个提醒，选最关键的。',
      '6. 有值得复用的新结论才 save_note；research_topic 已保存的不要重复存。',
      '7. 最多 6 步；工具失败说明原因并继续。',
      '8. 最终用中文 3–5 句：先结论，再下一步；不要复述 JSON，不要编造没调用过的结果。'
    ].join('\n');
  }

  function makeContext() {
    return {
      getCode: function () { return state.code; },
      reviewCode: reviewCode,
      askResearcher: askResearcher,
      onPlan: function (plan) {
        state.plan = plan;
        renderPlan();
        setTab('plan');
        toast('计划已更新：' + plan.tasks.length + ' 项');
      },
      onReview: function (r) {
        state.review = {
          score: r.score, grade: r.grade, coverage: r.coverage,
          issues: r.issues.length, high: r.issues.filter(function (i) { return i.severity === 'high'; }).length,
          failedTests: r.tests.filter(function (t) { return t.status === 'fail' || t.status === 'error'; }).length,
          testsTotal: r.tests.length,
          topIssues: r.issues.slice(0, 6)
        };
        state.missed = false;
        renderCodeResult();
        setTab('code');
      },
      onNotes: function () { renderKnowledge(); if ($('#kGrid')) renderKOverlay(); },
      onReminders: function () { renderReminders(); }
    };
  }

  async function askResearcher(topic, angle) {
    if (!data.settings.key) throw new Error('还没有配置 API Key');
    var provider = new WBRuntime.Provider(data.settings);
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 60000);
    var system = [
      '你是 StudyDesk 的 AI 通识研究员，面向大学生。',
      '只输出严格 JSON，不要 markdown 代码块：',
      '{"title":"不超过24字","summary":"2-3句","key_points":["4条"],"example":"一个例子","pitfalls":["3条"],"tags":["3个"]}',
      '不要编造具体数字/论文引用/时间；有争议写“存在不同观点”。'
    ].join('\n');
    try {
      var resp = await provider.chat([
        { role: 'system', content: system },
        { role: 'user', content: '主题：' + topic + (angle ? '\n角度：' + angle : '') }
      ], [], ctrl.signal);
      var text = String(resp.message.content || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
      var card;
      try { card = JSON.parse(text); } catch (e) {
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
    } finally { clearTimeout(timer); }
  }

  function setRunning(running) {
    state.running = running;
    els.runStatus.hidden = !running;
    els.btnSend.disabled = running;
    if (!running) {
      els.runStatusText.textContent = 'Agent 正在执行…';
      els.btnStop.textContent = '停止';
    }
  }

  async function runAgent(goal) {
    if (state.running) return;
    goal = String(goal || '').trim();
    if (!goal) { toast('先写一个目标', 'error'); return; }
    if (!data.settings.key) { openSettings(); toast('先填 API Key', 'error'); return; }

    state.controller = new AbortController();
    setRunning(true);
    addUserMessage(goal);
    els.goalInput.value = '';
    autoGrow();
    state.lastGoal = goal;
    data.lastGoal = goal;
    S.save();
    addRecent(goal);

    var provider = new WBRuntime.Provider(data.settings);
    var tools = WBTools.create(makeContext());
    var runtime = new WBRuntime.Runtime({
      provider: provider,
      tools: tools,
      maxSteps: 6,
      systemPrompt: systemPrompt(),
      onEvent: function (ev) {
        if (ev.type === 'assistant') {
          els.runStatusText.textContent = 'Agent 正在执行 · 第 ' + ev.step + ' 步';
          addAgentStep(ev);
        } else if (ev.type === 'tool-start') {
          updateActionStart(ev);
        } else if (ev.type === 'tool-end') {
          updateActionEnd(ev);
        } else if (ev.type === 'final') {
          addAnswer(ev.content);
        }
      }
    });

    try {
      var res = await runtime.run(goal, {
        signal: state.controller.signal,
        getCode: function () { return state.code; },
        reviewCode: reviewCode,
        askResearcher: askResearcher,
        onPlan: function (plan) { state.plan = plan; renderPlan(); setTab('plan'); toast('计划已更新：' + plan.tasks.length + ' 项'); },
        onReview: function (r) {
          state.review = {
            score: r.score, grade: r.grade, coverage: r.coverage,
            issues: r.issues.length, high: r.issues.filter(function (i) { return i.severity === 'high'; }).length,
            failedTests: r.tests.filter(function (t) { return t.status === 'fail' || t.status === 'error'; }).length,
            testsTotal: r.tests.length,
            topIssues: r.issues.slice(0, 6)
          };
          state.missed = false;
          renderCodeResult();
          setTab('code');
        },
        onNotes: function () { renderKnowledge(); if ($('#kGrid')) renderKOverlay(); },
        onReminders: function () { renderReminders(); }
      });
      if (res.limited) addError('达到 6 步上限，Agent 先停在这里。可以继续追问，或把目标拆小。');
    } catch (err) {
      if (err && (err.name === 'AbortError' || String(err.message).indexOf('abort') !== -1)) {
        addError('已停止这次执行。');
      } else {
        var msg = 'Agent 执行失败：' + (err.message || err);
        if (String(err.message || '').indexOf('401') !== -1) msg += '\nKey 可能无效或没有权限，去设置里检查。';
        else if (String(err.message || '').indexOf('Failed to fetch') !== -1) msg += '\n网络或 CORS 问题，确认 Base URL 是 https://api.deepseek.com';
        addError(msg);
      }
    } finally {
      setRunning(false);
      state.controller = null;
      renderWelcomeMeta();
    }
  }

  /* ------------------------------------------------------------------ 最近任务 */
  function getRecent() {
    try { return JSON.parse(localStorage.getItem('studydesk.recent') || '[]'); } catch (e) { return []; }
  }

  function addRecent(goal) {
    var list = getRecent().filter(function (x) { return x.goal !== goal; });
    list.unshift({ goal: goal, ts: Date.now() });
    localStorage.setItem('studydesk.recent', JSON.stringify(list.slice(0, 3)));
    renderRecent();
  }

  function renderRecent() {
    var list = getRecent();
    if (!list.length) { els.recent.innerHTML = ''; return; }
    els.recent.innerHTML = '<div class="recent-title">最近</div>' + list.map(function (x) {
      return '<button class="recent-item" data-recent="' + esc(x.goal) + '" type="button"><span>' + esc(x.goal) + '</span><time>' + new Date(x.ts).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }) + '</time></button>';
    }).join('');
  }

  /* ------------------------------------------------------------------ 初始化 */
  function autoGrow() {
    var t = els.goalInput;
    t.style.height = 'auto';
    t.style.height = Math.min(t.scrollHeight, 150) + 'px';
  }

  function init() {
    els = {
      chatScroll: $('#chatScroll'),
      welcome: $('#welcome'),
      welcomeTitle: $('#welcomeTitle'),
      welcomeModel: $('#welcomeModel'),
      messages: $('#messages'),
      recent: $('#recent'),
      goalInput: $('#goalInput'),
      composer: $('#composer'),
      btnSend: $('#btnSend'),
      runStatus: $('#runStatus'),
      runStatusText: $('#runStatusText'),
      btnStop: $('#btnStop'),
      planEmpty: $('#planEmpty'),
      planContent: $('#planContent'),
      planTotal: $('#planTotal'),
      planBar: $('#planBar'),
      planMeta: $('#planMeta'),
      planTasks: $('#planTasks'),
      engineState: $('#engineState'),
      btnLoadSample: $('#btnLoadSample'),
      btnClearCode: $('#btnClearCode'),
      btnRunReview: $('#btnRunReview'),
      codeResult: $('#codeResult'),
      issueList: $('#issueList'),
      knowledgeSearch: $('#knowledgeSearch'),
      knowledgeList: $('#knowledgeList'),
      kTotal: $('#kTotal'),
      btnOpenKnowledge: $('#btnOpenKnowledge'),
      reminderForm: $('#reminderForm'),
      remTopic: $('#remTopic'),
      remWhen: $('#remWhen'),
      reminderList: $('#reminderList'),
      btnNotifyPerm: $('#btnNotifyPerm'),
      btnNewTask: $('#btnNewTask'),
      btnTheme: $('#btnTheme'),
      btnSettings: $('#btnSettings'),
      btnSpace: $('#btnSpace'),
      btnBackChat: $('#btnBackChat'),
      todayLabel: $('#todayLabel'),
      spaceHint: $('#spaceHint'),
      overlay: $('#overlay'),
      sheet: $('#sheet'),
      toast: $('#toast'),
      importFile: $('#importFile'),
      notesFile: $('#notesFile'),
      codeFile: $('#codeFile')
    };

    applyTheme(state.theme);
    els.todayLabel.textContent = new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' });
    els.remWhen.value = localDatetimeValue(new Date(Date.now() + 3600 * 1000));
    initCodeEditor();
    renderPlan();
    renderCodeResult();
    renderKnowledge();
    renderReminders();
    renderRecent();
    renderWelcomeMeta();
    if (state.lastGoal) els.goalInput.value = state.lastGoal;
    autoGrow();

    // theme / new task
    els.btnTheme.addEventListener('click', function () { applyTheme(state.theme === 'dark' ? 'light' : 'dark'); });
    els.btnNewTask.addEventListener('click', function () {
      if (state.running && state.controller) state.controller.abort();
      clearMessages();
      els.goalInput.value = '';
      autoGrow();
      setTab('plan');
      els.goalInput.focus();
    });
    els.btnSettings.addEventListener('click', openSettings);
    els.btnSpace.addEventListener('click', function () { document.body.classList.add('show-space'); });
    els.btnBackChat.addEventListener('click', function () { document.body.classList.remove('show-space'); });

    // suggestions
    $$('.suggest').forEach(function (b) {
      b.addEventListener('click', function () {
        var kind = b.dataset.suggest;
        els.goalInput.value = PRESETS[kind] || '';
        autoGrow();
        els.goalInput.focus();
        if (kind === 'code') setTab('code');
      });
    });
    els.recent.addEventListener('click', function (e) {
      var b = e.target.closest('[data-recent]');
      if (!b) return;
      els.goalInput.value = b.dataset.recent;
      autoGrow();
      els.goalInput.focus();
    });

    // composer
    els.goalInput.addEventListener('input', autoGrow);
    els.goalInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        runAgent(els.goalInput.value);
      }
    });
    els.composer.addEventListener('submit', function (e) {
      e.preventDefault();
      runAgent(els.goalInput.value);
    });
    els.btnStop.addEventListener('click', function () { if (state.controller) state.controller.abort(); });

    // tabs
    $$('.space-tab').forEach(function (b) {
      b.addEventListener('click', function () { setTab(b.dataset.tab); });
    });

    // plan
    els.planTasks.addEventListener('click', function (e) {
      var label = e.target.closest('[data-task]');
      if (!label || !state.plan) return;
      var idx = Number(label.dataset.task);
      var plan = S.toggleTask(state.plan.id, idx);
      if (plan) { state.plan = plan; renderPlan(); }
    });

    // code
    els.btnRunReview.addEventListener('click', runReview);
    els.btnClearCode.addEventListener('click', function () { state.cm.setValue(''); state.code = ''; });
    els.btnLoadSample.addEventListener('click', function () {
      fetch('samples/buggy.py').then(function (r) { return r.text(); }).then(function (t) {
        state.cm.setValue(t);
        state.code = t;
        toast('已载入问题示例');
      });
    });

    // knowledge
    els.knowledgeSearch.addEventListener('input', renderKnowledge);
    els.btnOpenKnowledge.addEventListener('click', openKnowledge);

    // reminders
    els.reminderForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var topic = els.remTopic.value.trim();
      var when = els.remWhen.value;
      if (!topic || !when) return;
      var at = new Date(when);
      if (isNaN(at)) { toast('时间格式不对', 'error'); return; }
      S.addReminder({ topic: topic, at: at });
      els.remTopic.value = '';
      renderReminders();
      toast('提醒已添加');
    });
    els.reminderList.addEventListener('click', function (e) {
      var t = e.target.closest('[data-rem-toggle]');
      if (t) { S.toggleReminder(t.dataset.remToggle); renderReminders(); return; }
      var d = e.target.closest('[data-rem-del]');
      if (d) { S.deleteReminder(d.dataset.remDel); renderReminders(); }
    });
    els.btnNotifyPerm.addEventListener('click', askPermission);

    // action expand
    els.messages.addEventListener('click', function (e) {
      var row = e.target.closest('.action');
      if (!row) return;
      var detail = els.messages.querySelector('[data-detail="' + row.dataset.call + '"]');
      if (!detail) return;
      var open = !detail.hidden;
      detail.hidden = open;
      row.classList.toggle('open', !open);
    });

    // files
    els.notesFile.addEventListener('change', function () {
      var files = Array.prototype.slice.call(this.files || []);
      if (files.length) importNotes(files).catch(function (err) { toast('导入失败：' + err.message, 'error'); });
      this.value = '';
    });
    els.importFile.addEventListener('change', function () {
      var f = this.files && this.files[0];
      if (!f) return;
      var r = new FileReader();
      r.onload = function () {
        try {
          S.importData(String(r.result));
          location.reload();
        } catch (err) { toast('导入失败：' + err.message, 'error'); }
      };
      r.readAsText(f);
      this.value = '';
    });

    bindSheet();
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (!els.overlay.hidden) closeSheet();
        else if (state.running && state.controller) state.controller.abort();
      }
    });

    setTimeout(function () { ensurePy().catch(function () {}); }, 1200);
    setInterval(checkDue, 15000);

    if ('serviceWorker' in navigator && /^https?:/.test(location.protocol)) {
      navigator.serviceWorker.register('./sw.js').catch(function () {});
    }
  }

  init();
})();
