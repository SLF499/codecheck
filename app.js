/*!
 * 代码体检 · app.js
 * 纯原生 JS：CodeMirror + Pyodide + 报告渲染
 */
(function () {
  'use strict';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  var state = {
    py: null,
    ready: false,
    running: false,
    result: null,
    code: '',
    fix: null,
    tab: 'issues',
    prevScore: null,
    ai: loadAI()
  };

  var cm = null;
  var missMarks = [];
  var reportBody = $('#reportBody');
  var engineState = $('#engineState');
  var engineText = $('#engineText');
  var btnRun = $('#btnRun');

  /* ------------------------------------------------------------------ 存储 */
  function loadAI() {
    try { return JSON.parse(localStorage.getItem('codecheck.ai') || '{}') || {}; } catch (e) { return {}; }
  }
  function saveAI(cfg) {
    state.ai = cfg;
    try { localStorage.setItem('codecheck.ai', JSON.stringify(cfg)); } catch (e) {}
  }
  function loadSavedCode() {
    try { return localStorage.getItem('codecheck.code') || ''; } catch (e) { return ''; }
  }
  function saveCode(code) {
    try { localStorage.setItem('codecheck.code', code); } catch (e) {}
  }

  /* ------------------------------------------------------------------ 引擎 */
  var loadTimer = 0;
  function startLoadTimer() {
    var t0 = Date.now();
    clearInterval(loadTimer);
    loadTimer = setInterval(function () {
      var el = document.getElementById('loadSec');
      if (el) el.textContent = Math.round((Date.now() - t0) / 1000);
    }, 1000);
  }
  function stopLoadTimer() { clearInterval(loadTimer); }

  function setEngine(kind, text) {
    engineState.classList.remove('ready', 'error');
    if (kind === 'ready') engineState.classList.add('ready');
    if (kind === 'error') engineState.classList.add('error');
    engineText.textContent = text;
  }

  async function initEngine() {
    var sources = [
      'https://cdn.npmmirror.com/packages/pyodide/0.28.0/files/',
      'https://unpkg.com/pyodide@0.28.0/',
      './pyodide/'
    ];
    var py = null, lastErr = null;
    for (var i = 0; i < sources.length; i++) {
      try {
        if (typeof loadPyodide !== 'function') {
          await new Promise(function (resolve, reject) {
            var s = document.createElement('script');
            s.src = './pyodide/pyodide.js';
            s.onload = resolve;
            s.onerror = function () { reject(new Error('Pyodide loader 加载失败')); };
            document.head.appendChild(s);
          });
        }
        py = await loadPyodide({ indexURL: sources[i] });
        break;
      } catch (err) {
        lastErr = err;
        console.warn('Pyodide source failed:', sources[i], err);
        if (i < sources.length - 1) setEngine('', '切换备用线路…');
      }
    }
    if (!py) {
      stopLoadTimer();
      setEngine('error', 'Python 引擎加载失败');
      btnRun.querySelector('span').textContent = '引擎未就绪';
      renderEngineError(lastErr);
      return;
    }
    try {
      var analyzer = await (await fetch('analyzer.py', { cache: 'no-cache' })).text();
      py.runPython(analyzer);
      state.py = py;
      state.ready = true;
      stopLoadTimer();
      setEngine('ready', 'Python 引擎就绪');
      btnRun.disabled = false;
      if (btnRun.querySelector('span').textContent === '引擎加载中…') {
        btnRun.querySelector('span').textContent = '开始体检';
      }
      if (!state.result) renderIntro();
    } catch (err) {
      console.error(err);
      stopLoadTimer();
      setEngine('error', 'Python 引擎加载失败');
      btnRun.querySelector('span').textContent = '引擎未就绪';
      renderEngineError(err);
    }
  }

  /* ------------------------------------------------------------------ 编辑器 */
  function initEditor() {
    cm = CodeMirror.fromTextArea($('#code'), {
      mode: 'python',
      theme: 'codecheck',
      lineNumbers: true,
      indentUnit: 4,
      tabSize: 4,
      lineWrapping: false,
      autofocus: true,
      styleActiveLine: true,
      matchBrackets: true,
      autoCloseBrackets: true,
      extraKeys: {
        Tab: function (c) { c.replaceSelection('    '); },
        'Ctrl-Enter': function () { runAnalysis(); },
        'Cmd-Enter': function () { runAnalysis(); }
      }
    });
    cm.setSize('100%', '100%');
    cm.on('cursorActivity', function () {
      var c = cm.getCursor();
      $('#cursorInfo').textContent = '行 ' + (c.line + 1) + '，列 ' + (c.ch + 1);
    });
    var saveTimer = 0;
    cm.on('change', function () {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(function () { saveCode(cm.getValue()); }, 400);
    });
  }

  function gotoLine(line) {
    if (!cm) return;
    var l = Math.max(0, line - 1);
    cm.setCursor({ line: l, ch: 0 });
    cm.focus();
    cm.scrollIntoView({ line: l, ch: 0 }, 120);
    cm.addLineClass(l, 'background', 'line-hit');
    setTimeout(function () { cm.removeLineClass(l, 'background', 'line-hit'); }, 1600);
  }

  function clearMissMarks() {
    if (!cm) return;
    missMarks.forEach(function (l) { cm.removeLineClass(l, 'background', 'line-miss'); });
    missMarks = [];
  }

  function markMissed() {
    var cov = state.result && state.result.coverage;
    if (!cov || !cov.missed || !cov.missed.length) { toast('没有未覆盖的行'); return; }
    clearMissMarks();
    missMarks = cov.missed.map(function (n) { return n - 1; }).filter(function (l) {
      return l >= 0 && l < cm.lineCount();
    });
    missMarks.forEach(function (l) { cm.addLineClass(l, 'background', 'line-miss'); });
    if (missMarks.length) cm.scrollIntoView({ line: missMarks[0], ch: 0 }, 80);
    toast('已标出 ' + missMarks.length + ' 行未覆盖代码');
  }

  /* ------------------------------------------------------------------ 跑分析 */
  function analyze(source) {
    state.py.globals.set('SRC_CODE', source);
    var raw = state.py.runPython('analyze(SRC_CODE)');
    return JSON.parse(raw);
  }

  function getFix(source) {
    state.py.globals.set('SRC_CODE', source);
    return JSON.parse(state.py.runPython('autofix(SRC_CODE)'));
  }

  function runAnalysis(opts) {
    opts = opts || {};
    if (!state.ready) { toast('Python 引擎还在加载，请稍等几秒'); return; }
    if (state.running) return;
    var source = cm.getValue();
    if (!source.trim()) { toast('先写点代码，或载入左侧示例'); return; }
    if (source.length > 120000) { toast('代码太长了，先控制在 12 万字符以内'); return; }

    state.running = true;
    btnRun.disabled = true;
    btnRun.querySelector('span').textContent = '体检中…';
    state.tab = 'issues';
    state.fix = null;
    clearMissMarks();
    state.prevScore = opts.fromFix ? state.prevScore : null;

    renderLoading();
    reportBody.scrollTop = 0;

    // 让浏览器先把 loading 画出来，再跑同步的 Python
    setTimeout(function () {
      var t0 = performance.now();
      try {
        var result = analyze(source);
        var ms = Math.round(performance.now() - t0);
        state.result = result;
        state.code = source;
        state.lastMs = ms;
        var delta = (opts.fromFix && state.prevScore != null) ? result.score - state.prevScore : null;
        renderReport(result, { ms: ms, fromFix: !!opts.fromFix, delta: delta });
        if (window.innerWidth <= 820) {
          setTimeout(function () {
            var pane = document.getElementById('reportPane');
            if (pane) pane.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, 100);
        }
        if (result.syntax) toast('语法错误：第 ' + result.syntax.line + ' 行', 'error');
      } catch (err) {
        console.error(err);
        renderError(err);
      } finally {
        state.running = false;
        btnRun.disabled = false;
        btnRun.querySelector('span').textContent = '再次体检';
        state.prevScore = null;
      }
    }, 60);
  }

  /* ------------------------------------------------------------------ 渲染：空状态 */
  var SAMPLES = [
    { id: 'buggy', title: '成绩管理', desc: '9 个问题：可变默认参数、裸 except、eval…', tag: '推荐演示' },
    { id: 'clean', title: '规范示例', desc: '结构清晰、带 doctest，看看满分长什么样', tag: '满分' },
    { id: 'crash', title: '运行时崩溃', desc: '冒烟测试直接抓到 3 个异常', tag: '测试失败' }
  ];

  function renderIntro() {
    reportBody.innerHTML =
      '<div class="intro">' +
        '<span class="intro-badge">PYTHON · 本地运行 · 不上传</span>' +
        '<h1>交作业前，先做一次体检</h1>' +
        '<p>左边是代码编辑区，已经放了一份示例。点「开始体检」，会跑 AST 规则、doctest 和冒烟测试，再告诉你哪里可能扣分。</p>' +
        '<div class="sample-list">' +
          SAMPLES.map(function (s, i) {
            return '<button class="sample-card" type="button" data-act="sample" data-sample="' + s.id + '">' +
              '<span class="sample-num">0' + (i + 1) + '</span>' +
              '<span class="sample-main"><b>' + esc(s.title) + '</b><span>' + esc(s.desc) + '</span></span>' +
              '<span class="sample-tag">' + esc(s.tag) + '</span>' +
            '</button>';
          }).join('') +
        '</div>' +
        '<ul class="intro-points">' +
          '<li>12 条规则：可变默认参数、== None、裸 except、eval、未使用 import、复杂度过高…</li>' +
          '<li>真的执行：doctest + 自动构造参数的冒烟测试，异常会被抓住</li>' +
          '<li>一键修复：3 类安全问题直接改，改完自动复检、对比分数</li>' +
        '</ul>' +
        '<p class="intro-score"><b>评分</b> 100 起步 · 高危 −12 · 中等 −7 · 轻微 −3 · 每个失败测试 −8</p>' +
        (state.ready ? '' :
          '<div class="engine-loading"><span class="spinner"></span>' +
            '<div><b>Python 引擎加载中… 已等待 <span id="loadSec">0</span>s</b><br>' +
            '<span>首次约 12MB，通常 5–15 秒；加载完成后会缓存。</span></div>' +
          '</div>') +
        '<p class="intro-note">代码不会离开浏览器；所有检查都在本机完成。</p>' +
      '</div>';
  }

  function renderEngineError(err) {
    reportBody.innerHTML =
      '<div class="empty-state">' +
        '<b>Python 引擎没加载成功</b><br>' +
        '请确认 <code>pyodide/</code> 目录完整，然后刷新页面重试。<br>' +
        '<span style="color:var(--faint)">' + esc(String(err && err.message || err).slice(0, 220)) + '</span>' +
      '</div>';
  }

  function renderLoading() {
    reportBody.innerHTML =
      '<div class="report">' +
        '<div class="loading-box"><span class="spinner"></span><div><b>正在体检…</b><br>' +
        '<span>解析 AST → 跑规则 → 执行测试 → 评分</span></div></div>' +
      '</div>';
  }

  function renderError(err) {
    reportBody.innerHTML =
      '<div class="empty-state"><b>体检失败</b><br>' +
      esc(String(err && err.message || err).slice(0, 300)) +
      '<br><br>可以刷新页面后重试。</div>';
  }

  /* ------------------------------------------------------------------ 渲染：报告 */
  function gradeTitle(score, syntax) {
    if (syntax) return '语法没通过';
    if (score >= 90) return '很干净，可以交了';
    if (score >= 75) return '还不错，修几处更稳';
    if (score >= 60) return '能用，但坑不少';
    return '建议先修再交';
  }
  function gradeClass(score) {
    if (score >= 90) return '';
    if (score >= 75) return 'b';
    if (score >= 60) return 'c';
    return score > 0 ? 'd' : 'f';
  }
  function gradeLetter(score, syntax) {
    if (syntax) return 'F';
    if (score >= 90) return 'A';
    if (score >= 75) return 'B';
    if (score >= 60) return 'C';
    return 'D';
  }

  function scoreRing(score) {
    var r = 54, c = 2 * Math.PI * r;
    var len = Math.max(0, Math.min(100, score)) / 100 * c;
    var colors = score >= 90 ? ['#c8f751', '#5eead4']
      : score >= 75 ? ['#d9f99d', '#5eead4']
      : score >= 60 ? ['#fbbf24', '#fcd34d']
      : ['#ff6b6b', '#fb923c'];
    return '<div class="ring-wrap">' +
      '<svg class="ring" viewBox="0 0 128 128" aria-hidden="true">' +
        '<defs><linearGradient id="ringGrad" x1="0" y1="0" x2="1" y2="1">' +
          '<stop offset="0" stop-color="' + colors[0] + '"/><stop offset="1" stop-color="' + colors[1] + '"/>' +
        '</linearGradient></defs>' +
        '<circle class="track" cx="64" cy="64" r="' + r + '"/>' +
        '<circle class="value" cx="64" cy="64" r="' + r + '" stroke-dasharray="' + len.toFixed(1) + ' ' + (c - len).toFixed(1) + '"/>' +
      '</svg>' +
      '<div class="ring-center"><span class="ring-score" id="ringScore">0</span><span class="ring-max">/ 100</span></div>' +
    '</div>';
  }

  function issueHtml(item, source) {
    var line = source.split('\n')[item.line - 1] || '';
    return '<div class="issue ' + item.severity + '" data-act="goto" data-line="' + item.line + '" title="点击跳到第 ' + item.line + ' 行">' +
      '<div class="issue-top">' +
        '<span class="sev-badge ' + item.severity + '">' + (item.severity === 'high' ? '高' : item.severity === 'medium' ? '中' : '低') + '</span>' +
        '<span class="issue-title">' + esc(item.title) + '</span>' +
        (item.fixable ? '<span class="issue-fixable">可自动修复</span>' : '') +
        '<span class="issue-line">L' + item.line + '</span>' +
      '</div>' +
      '<p class="issue-msg">' + esc(item.message) + '</p>' +
      (line.trim() ? '<code class="issue-code">' + esc(line.trim().slice(0, 140)) + '</code>' : '') +
      '<p class="issue-hint">' + esc(item.hint) + '</p>' +
    '</div>';
  }

  function testHtml(t) {
    var icon = t.status === 'pass' ? '✓' : t.status === 'skip' ? '–' : '✕';
    var kind = t.kind === 'doctest' ? 'doctest' : t.kind === 'smoke' ? '冒烟' : t.kind === 'import' ? '导入' : t.kind;
    return '<div class="test ' + t.status + '">' +
      '<span class="ico">' + icon + '</span>' +
      '<span class="test-name">' + esc(t.name) + '</span>' +
      '<span class="test-kind">' + esc(kind) + '</span>' +
      (t.detail ? '<span class="test-detail">' + esc(t.detail) + '</span>' : '') +
    '</div>';
  }

  function diffHtml(diff) {
    return diff.split('\n').map(function (line) {
      var cls = 'ctx';
      if (/^\+\+\+|^---/.test(line)) cls = 'hunk';
      else if (/^@@/.test(line)) cls = 'hunk';
      else if (/^\+/.test(line)) cls = 'add';
      else if (/^-/.test(line)) cls = 'del';
      return '<span class="' + cls + '">' + esc(line || ' ') + '</span>';
    }).join('');
  }

  function renderReport(res, meta) {
    meta = meta || {};
    var issues = res.issues || [];
    var tests = res.tests || [];
    var cov = res.coverage || { pct: 0, total: 0, covered: 0, missed: [] };
    var fixable = issues.filter(function (i) { return i.fixable; }).length;
    var high = issues.filter(function (i) { return i.severity === 'high'; }).length;
    var failed = tests.filter(function (t) { return t.status === 'fail' || t.status === 'error'; }).length;
    var score = res.score;

    var trace = '<div class="trace">' +
      '<span class="trace-step done"><span class="tick">✓</span> AST 解析</span>' +
      '<span class="trace-step done"><span class="tick">✓</span> ' + issues.length + ' 个问题</span>' +
      '<span class="trace-step done"><span class="tick">✓</span> ' + tests.length + ' 项测试</span>' +
      '<span class="trace-step done"><span class="tick">✓</span> 覆盖率 ' + cov.pct + '%</span>' +
      '<span class="trace-step done"><span class="tick">✓</span> ' + (meta.ms || 0) + ' ms</span>' +
    '</div>';

    var html = '<div class="report">' +
      '<div class="score-head">' +
        scoreRing(score) +
        '<div class="score-info">' +
          '<div class="grade-line">' +
            '<span class="grade-badge ' + gradeClass(score) + '">' + gradeLetter(score, res.syntax) + '</span>' +
            '<span class="grade-title">' + gradeTitle(score, res.syntax) + '</span>' +
            (meta.delta ? '<span class="delta">' + (meta.delta > 0 ? '+' : '') + meta.delta + ' 分</span>' : '') +
          '</div>' +
          '<div class="score-sub"><b>' + issues.length + '</b> 个问题' +
            (high ? '（<b>' + high + '</b> 个高优先级）' : '') +
            ' · <b>' + tests.length + '</b> 项测试' +
            (failed ? '（<b style="color:var(--red)">' + failed + '</b> 个失败）' : '') +
            '<br>' + res.metrics.loc + ' 行代码 · ' + res.metrics.functions + ' 个函数 · 覆盖率 <b>' + cov.pct + '%</b></div>' +
        '</div>' +
      '</div>' +
      trace +
      '<div class="actions">' +
        (fixable && state.tab !== 'fix' ? '<button class="btn-fix" type="button" data-act="fix">一键修复 ' + fixable + ' 处</button>' : '') +
        '<button class="btn-ghost" type="button" data-act="ai">AI 点评</button>' +
        '<button class="btn-ghost" type="button" data-act="share">分享卡</button>' +
        '<button class="btn-ghost" type="button" data-act="teacher">交给老师</button>' +
        '<button class="btn-ghost" type="button" data-act="copy">复制报告</button>' +
        '<button class="btn-ghost" type="button" data-act="download">下载报告</button>' +
      '</div>' +
      '<div class="tabs">' +
        '<button class="tab ' + (state.tab === 'issues' ? 'active' : '') + '" data-act="tab" data-tab="issues">问题<span class="count">' + issues.length + '</span></button>' +
        '<button class="tab ' + (state.tab === 'tests' ? 'active' : '') + '" data-act="tab" data-tab="tests">测试<span class="count">' + tests.length + '</span></button>' +
        (state.fix ? '<button class="tab ' + (state.tab === 'fix' ? 'active' : '') + '" data-act="tab" data-tab="fix">修复<span class="count">' + state.fix.changed + '</span></button>' : '') +
      '</div>' +
      '<div class="tab-panel" data-panel="issues"' + (state.tab === 'issues' ? '' : ' hidden') + '>' +
        (issues.length
          ? '<div class="issue-list">' + issues.map(function (i) { return issueHtml(i, state.code); }).join('') + '</div>'
          : '<div class="empty-state"><b>没有发现明显问题。</b><br>继续保持：类型注解、清晰命名、给关键函数写 doctest。</div>') +
      '</div>' +
      '<div class="tab-panel" data-panel="tests"' + (state.tab === 'tests' ? '' : ' hidden') + '>' +
        (cov.total ?
          '<div class="coverage">' +
            '<div class="cov-head"><span>测试覆盖率</span><b class="cov-' + (cov.pct >= 80 ? 'high' : cov.pct >= 50 ? 'mid' : 'low') + '">' + cov.pct + '%</b></div>' +
            '<div class="cov-track"><i class="cov-' + (cov.pct >= 80 ? 'high' : cov.pct >= 50 ? 'mid' : 'low') + '" style="width:' + cov.pct + '%"></i></div>' +
            '<p>执行了 ' + cov.covered + ' / ' + cov.total + ' 行。' +
              (cov.missed.length ? ' <button class="link-btn" type="button" data-act="markmiss">在编辑器里标出未覆盖行</button>' : ' 全部覆盖。') +
            '</p>' +
          '</div>' : '') +
        (tests.length
          ? '<div class="test-list">' + tests.map(testHtml).join('') + '</div>' + (res.stdout ? '<div class="stdout">' + esc(res.stdout) + '</div>' : '')
          : '<div class="empty-state">没有可运行的测试。给函数加上类型注解或 doctest，体检就能自动构造用例。</div>') +
      '</div>' +
      (state.fix ? '<div class="tab-panel" data-panel="fix"' + (state.tab === 'fix' ? '' : ' hidden') + '>' +
        '<div class="diff-wrap">' +
          '<div class="diff-head"><span>修复了 ' + state.fix.changed + ' 处（' + (state.fix.kinds || []).join(' / ') + '）</span>' +
            '<button class="btn-fix" style="padding:6px 10px;font-size:11.5px" type="button" data-act="apply">应用修复并复检</button>' +
          '</div>' +
          '<pre class="diff">' + diffHtml(state.fix.diff) + '</pre>' +
        '</div>' +
      '</div>' : '') +
      '<p class="report-foot"><span class="lock">本地</span> 代码只在浏览器内运行，不会上传；报告可以复制或下载。</p>' +
      '</div>';

    reportBody.innerHTML = html;
    animateScore(score);
  }

  function animateScore(target) {
    var el = $('#ringScore');
    if (!el) return;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) { el.textContent = target; return; }
    var t0 = performance.now(), dur = 700;
    function frame(t) {
      var p = Math.min(1, (t - t0) / dur);
      var e = 1 - Math.pow(1 - p, 3);
      el.textContent = Math.round(target * e);
      if (p < 1) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  /* ------------------------------------------------------------------ 操作 */
  function prepareFix() {
    if (!state.ready) return;
    try {
      state.fix = getFix(state.code);
      state.tab = 'fix';
      renderReport(state.result, { ms: state.lastMs || 0 });
      toast('生成修复建议 ' + state.fix.changed + ' 处');
    } catch (err) {
      console.error(err);
      toast('生成修复失败：' + (err.message || err), 'error');
    }
  }

  function applyFix() {
    if (!state.fix) return;
    state.prevScore = state.result.score;
    cm.setValue(state.fix.source);
    state.fix = null;
    runAnalysis({ fromFix: true });
  }

  function reportText() {
    var r = state.result;
    if (!r) return '';
    var lines = [];
    lines.push('代码体检报告');
    lines.push('时间：' + new Date().toLocaleString('zh-CN'));
    lines.push('得分：' + r.score + ' / 100（' + gradeLetter(r.score, r.syntax) + '）');
    lines.push('问题：' + r.issues.length + ' 个，测试：' + r.tests.length + ' 项，覆盖率：' + ((r.coverage && r.coverage.pct) || 0) + '%');
    lines.push('');
    r.issues.forEach(function (i, idx) {
      lines.push((idx + 1) + '. [L' + i.line + '] ' + i.title + '——' + i.message);
    });
    lines.push('');
    lines.push('测试：');
    r.tests.forEach(function (t) { lines.push('- ' + t.name + '：' + t.status + (t.detail ? '（' + t.detail + '）' : '')); });
    return lines.join('\n');
  }

  function copyReport() {
    var text = reportText();
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('报告已复制'); }, function () { fallbackCopy(text); });
    } else fallbackCopy(text);
  }
  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast('报告已复制'); } catch (e) { toast('复制失败，请手动选择', 'error'); }
    ta.remove();
  }

  function truncate(s, n) {
    s = String(s || '');
    return s.length > n ? s.slice(0, n) + '…' : s;
  }

  function makeShareCard() {
    var r = state.result;
    if (!r) return null;
    var W = 1080, H = 1350;
    var c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    var g = c.getContext('2d');
    var ui = '"PingFang SC","Microsoft YaHei",system-ui,sans-serif';
    var mono = '"Cascadia Code",Consolas,monospace';
    var color = r.score >= 90 ? '#c8f751' : r.score >= 75 ? '#d9f99d' : r.score >= 60 ? '#fbbf24' : '#ff7a6b';

    g.fillStyle = '#0a0e14';
    g.fillRect(0, 0, W, H);
    var glow = g.createRadialGradient(0, 0, 0, 0, 0, 900);
    glow.addColorStop(0, 'rgba(200,247,81,0.16)');
    glow.addColorStop(1, 'rgba(200,247,81,0)');
    g.fillStyle = glow;
    g.fillRect(0, 0, W, H);
    var glow2 = g.createRadialGradient(W, H, 0, W, H, 760);
    glow2.addColorStop(0, 'rgba(94,234,212,0.10)');
    glow2.addColorStop(1, 'rgba(94,234,212,0)');
    g.fillStyle = glow2;
    g.fillRect(0, 0, W, H);

    g.strokeStyle = 'rgba(255,255,255,0.035)';
    g.lineWidth = 1;
    for (var x = 0; x < W; x += 72) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
    for (var y = 0; y < H; y += 72) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }

    function rr(px, py, pw, ph, rad) {
      g.beginPath();
      g.moveTo(px + rad, py);
      g.arcTo(px + pw, py, px + pw, py + ph, rad);
      g.arcTo(px + pw, py + ph, px, py + ph, rad);
      g.arcTo(px, py + ph, px, py, rad);
      g.arcTo(px, py, px + pw, py, rad);
      g.closePath();
    }

    rr(72, 72, 64, 64, 16);
    g.fillStyle = '#c8f751';
    g.fill();
    g.fillStyle = '#0a1204';
    g.font = '700 30px ' + mono;
    g.textAlign = 'center';
    g.fillText('</>', 104, 115);
    g.textAlign = 'left';
    g.fillStyle = '#e9eff6';
    g.font = '650 36px ' + ui;
    g.fillText('代码体检', 156, 108);
    g.fillStyle = '#8b97a8';
    g.font = '22px ' + ui;
    g.fillText('交作业前，先跑一遍', 156, 142);

    g.fillStyle = '#8b97a8';
    g.font = '22px ' + ui;
    g.fillText('体检得分', 72, 262);

    g.font = '700 200px ' + ui;
    var scoreText = String(r.score);
    var sw = g.measureText(scoreText).width;
    g.fillStyle = color;
    g.fillText(scoreText, 72, 458);
    g.fillStyle = '#5d6979';
    g.font = '28px ' + ui;
    g.fillText('/ 100', 72 + sw + 18, 448);

    var letter = r.syntax ? 'F' : r.score >= 90 ? 'A' : r.score >= 75 ? 'B' : r.score >= 60 ? 'C' : 'D';
    var title = gradeTitle(r.score, r.syntax);
    rr(72, 508, 56, 56, 14);
    g.fillStyle = color;
    g.fill();
    g.fillStyle = '#0a1204';
    g.font = '700 30px ' + ui;
    g.textAlign = 'center';
    g.fillText(letter, 100, 546);
    g.textAlign = 'left';
    g.fillStyle = '#e9eff6';
    g.font = '600 32px ' + ui;
    g.fillText(title, 148, 548);

    g.fillStyle = '#5d6979';
    g.font = '22px ' + ui;
    g.fillText(r.issues.length + ' 个问题 · ' + r.tests.length + ' 项测试 · ' + r.metrics.loc + ' 行代码', 72, 600);

    var top = r.issues.slice(0, 3);
    if (!top.length) {
      g.fillStyle = '#c8f751';
      g.font = '600 30px ' + ui;
      g.fillText('没有发现明显问题，可以交了。', 72, 680);
    }
    var sevColor = { high: '#ff6b6b', medium: '#fbbf24', low: '#7aa2ff' };
    top.forEach(function (it, i) {
      var iy = 660 + i * 150;
      g.fillStyle = sevColor[it.severity] || '#7aa2ff';
      g.fillRect(72, iy - 26, 5, 86);
      g.fillStyle = '#5d6979';
      g.font = '22px ' + mono;
      g.fillText('L' + it.line, 96, iy);
      g.fillStyle = '#e9eff6';
      g.font = '600 30px ' + ui;
      g.fillText(truncate(it.title, 18), 168, iy);
      g.fillStyle = '#8b97a8';
      g.font = '21px ' + ui;
      g.fillText(truncate(it.message, 34), 168, iy + 36);
    });

    g.strokeStyle = 'rgba(255,255,255,0.08)';
    g.beginPath();
    g.moveTo(72, 1190);
    g.lineTo(W - 72, 1190);
    g.stroke();

    g.fillStyle = '#e9eff6';
    g.font = '26px ' + mono;
    g.fillText('slf499.github.io/codecheck', 72, 1250);
    g.fillStyle = '#5d6979';
    g.font = '20px ' + ui;
    g.fillText('浏览器内运行 · 代码不上传 · 报告可复现', 72, 1290);
    g.textAlign = 'right';
    g.fillStyle = '#c8f751';
    g.font = '600 22px ' + ui;
    g.fillText('CODE CHECK', W - 72, 1290);
    g.textAlign = 'left';

    return c.toDataURL('image/png');
  }

  function showShareCard() {
    if (!state.result) { toast('先体检一次，再生成分享卡'); return; }
    var url = makeShareCard();
    if (!url) return;
    var r = state.result;
    openModal(
      '<div class="modal-bg" data-close></div>' +
      '<div class="modal-panel">' +
        '<div class="modal-head"><h2>分享卡</h2><button class="modal-close" type="button" data-close>✕</button></div>' +
        '<p class="desc">保存图片，发到班级群/朋友圈，让同学也先体检一下。</p>' +
        '<img class="share-img" src="' + url + '" alt="代码体检分享卡">' +
        '<div class="modal-actions">' +
          '<a class="btn-fix" style="text-align:center;text-decoration:none" download="代码体检-' + r.score + '分.png" href="' + url + '">保存图片</a>' +
          '<button class="btn-ghost" type="button" data-close>关闭</button>' +
        '</div>' +
      '</div>'
    );
  }

  function downloadFile(name, content, mime) {
    var blob = new Blob([content], { type: mime || 'application/octet-stream' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
  }

  function exportTeacherReport() {
    if (!state.result) { toast('先体检一次'); return; }
    openModal(
      '<div class="modal-bg" data-close></div>' +
      '<div class="modal-panel">' +
        '<div class="modal-head"><h2>导出给老师</h2><button class="modal-close" type="button" data-close>✕</button></div>' +
        '<p class="desc">老师端会把这些 JSON 汇总成班级薄弱点地图。名字只写在这份文件里。</p>' +
        '<div class="field"><label for="studentName">你的名字 / 学号</label><input id="studentName" type="text" maxlength="20" placeholder="例如 张三 2026001"></div>' +
        '<div class="modal-actions"><button class="btn-fix" type="button" id="doExport">导出 JSON</button><button class="btn-ghost" type="button" data-close>取消</button></div>' +
      '</div>'
    );
    $('#doExport').addEventListener('click', function () {
      var name = ($('#studentName').value || '').trim() || '匿名';
      var r = state.result;
      var data = {
        app: '代码体检',
        version: 1,
        student: name,
        score: r.score,
        grade: gradeLetter(r.score, r.syntax),
        issues: r.issues,
        tests: r.tests,
        coverage: r.coverage,
        metrics: r.metrics,
        createdAt: new Date().toISOString()
      };
      downloadFile('体检报告-' + name.replace(/[\\/:*?"<>|]/g, '_') + '-' + new Date().toISOString().slice(0, 10) + '.json',
        JSON.stringify(data, null, 2), 'application/json');
      closeModal();
      toast('报告已导出，发给老师即可');
    });
  }

  function downloadReport() {
    var r = state.result;
    if (!r) return;
    var rows = r.issues.map(function (i) {
      return '<li><b>L' + i.line + ' · ' + esc(i.title) + '</b><br>' + esc(i.message) + '<br><i>' + esc(i.hint) + '</i></li>';
    }).join('');
    var html = '<!doctype html><meta charset="utf-8"><title>代码体检报告</title>' +
      '<style>body{font:14px/1.7 -apple-system,"Microsoft YaHei",sans-serif;max-width:760px;margin:40px auto;padding:0 20px;color:#1b2430}' +
      'h1{font-size:26px;margin:0 0 4px}.score{font-size:44px;font-weight:700;color:#4d7c0f}ul{padding-left:20px}li{margin:10px 0}' +
      '.meta{color:#667}h2{font-size:16px;margin-top:28px}code{background:#f3f5f8;padding:2px 5px;border-radius:4px}</style>' +
      '<h1>代码体检报告</h1><p class="meta">' + esc(new Date().toLocaleString('zh-CN')) + '</p>' +
      '<p class="score">' + r.score + ' / 100</p>' +
      '<p>问题 ' + r.issues.length + ' 个 · 测试 ' + r.tests.length + ' 项 · ' + r.metrics.loc + ' 行代码</p>' +
      '<h2>问题清单</h2><ul>' + rows + '</ul>' +
      '<h2>测试</h2><ul>' + r.tests.map(function (t) { return '<li>' + esc(t.name) + '：' + t.status + (t.detail ? '（' + esc(t.detail) + '）' : '') + '</li>'; }).join('') + '</ul>' +
      '<p class="meta">由「代码体检」生成</p>';
    var blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '代码体检报告-' + new Date().toISOString().slice(0, 10) + '.html';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
    toast('报告已下载');
  }

  function loadSample(id, autoRun) {
    fetch('samples/' + id + '.py', { cache: 'no-cache' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then(function (text) {
        if (cm) {
          cm.setValue(text);
          cm.setCursor({ line: 0, ch: 0 });
          cm.focus();
        }
        state.result = null;
        state.fix = null;
        state.tab = 'issues';
        clearMissMarks();
        renderIntro();
        if (autoRun) setTimeout(function () { runAnalysis(); }, 120);
      })
      .catch(function (err) { toast('示例加载失败：' + err.message, 'error'); });
  }

  /* ------------------------------------------------------------------ AI */
  function openAIModal() {
    var cfg = state.ai || {};
    var defaultBase = cfg.base || 'https://api.deepseek.com';
    var html =
      '<div class="modal-bg" data-close></div>' +
      '<div class="modal-panel" role="dialog" aria-modal="true">' +
        '<div class="modal-head"><h2>AI 点评</h2><button class="modal-close" type="button" data-close>✕</button></div>' +
        '<p class="desc">用自己的 OpenAI 兼容接口（DeepSeek / 方舟等），让模型补充「最可能错在哪 + 建议补的 3 个测试」。Key 只保存在本机浏览器。</p>' +
        '<div class="field"><label for="aiBase">Base URL</label><input id="aiBase" value="' + esc(defaultBase) + '"></div>' +
        '<div class="field"><label for="aiModel">模型 / Endpoint ID</label><input id="aiModel" value="' + esc(cfg.model || 'deepseek-v4-flash') + '" placeholder="deepseek-v4-flash / deepseek-chat / doubao-..."></div>' +
        '<div class="field"><label for="aiKey">API Key</label><input id="aiKey" type="password" value="' + esc(cfg.key || '') + '" placeholder="sk-..."></div>' +
        '<label class="check-row"><input type="checkbox" id="aiThinkOff"' + (cfg.thinkOff === false ? '' : ' checked') + '> 关闭思考（DeepSeek V4 更快出正文）</label>' +
        '<div class="modal-actions"><button class="btn-fix" type="button" id="aiGo">开始点评</button><button class="btn-ghost" type="button" data-close>取消</button></div>' +
        '<div class="ai-out" id="aiOut"></div>' +
        '<p class="ai-warn">提示：浏览器会直接请求模型接口。若公司/学校网络拦截，可先不用 AI 点评——规则和测试结果本身已经完整。</p>' +
      '</div>';
    openModal(html);
    $('#aiGo').addEventListener('click', requestAI);
    if (!cfg.key) $('#aiOut').textContent = localReview();
  }

  function localReview() {
    var r = state.result;
    if (!r) return '先体检一次，再来看点评。';
    var high = r.issues.filter(function (i) { return i.severity === 'high'; }).slice(0, 2);
    var failed = r.tests.filter(function (t) { return t.status === 'fail' || t.status === 'error'; });
    var lines = ['本地快评（不需要 Key）', ''];
    if (high.length) {
      lines.push('最可能出错的地方：');
      high.forEach(function (i) { lines.push('· L' + i.line + ' ' + i.title + '：' + i.message); });
    } else {
      lines.push('没有高危问题；建议给关键函数补 doctest，把输入输出钉死。');
    }
    if (failed.length) {
      lines.push('', '现在就有测试失败：' + failed.map(function (t) { return t.name; }).join('、') + '。');
    }
    lines.push('', '建议补 3 个测试：空输入、边界值、异常输入。');
    lines.push('', '想更具体，填下面的 Key 让模型补充。');
    return lines.join('\n');
  }

  function formatAI(text) {
    var e = esc(text);
    e = e.replace(/```([a-zA-Z]*)\n([\s\S]*?)```/g, function (_, lang, code) {
      return '<pre class="ai-code">' + code.replace(/\n$/, '') + '</pre>';
    });
    e = e.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
    e = e.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    return e;
  }

  async function requestAI() {
    var base = $('#aiBase').value.trim().replace(/\/+$/, '');
    var model = $('#aiModel').value.trim();
    var key = $('#aiKey').value.trim();
    var thinkOff = $('#aiThinkOff').checked;
    var out = $('#aiOut');
    if (!base || !model || !key) { toast('Base URL、模型、Key 都要填', 'error'); return; }
    saveAI({ base: base, model: model, key: key, thinkOff: thinkOff });
    var btn = $('#aiGo');
    btn.disabled = true;
    btn.textContent = '请求中…';
    out.textContent = '';
    var r = state.result;
    var payload = {
      model: model,
      temperature: 0.3,
      max_tokens: 1200,
      messages: [
        { role: 'system', content: '你是一名严格但友好的 Python 代码审查老师。只输出中文，简洁，不要空话。' },
        { role: 'user', content:
          '下面是一份学生代码和我已经跑出的体检结果。请补充：\n' +
          '1）最可能出错的 2 个地方（带行号，说明为什么）；\n' +
          '2）建议补充的 3 个测试用例（可直接运行的 Python 代码）；\n' +
          '3）一句总体评价。\n不要重复我已经列出的问题。\n\n' +
          '【代码】\n' + state.code.slice(0, 7000) + '\n\n' +
          '【已有问题】\n' + (r ? r.issues.map(function (i) { return 'L' + i.line + ' ' + i.title + '：' + i.message; }).join('\n') : '无') }
      ]
    };
    if (thinkOff) payload.thinking = { type: 'disabled' };
    try {
      var resp = await fetch(base + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify(payload)
      });
      var text = await resp.text();
      if (!resp.ok) throw new Error('HTTP ' + resp.status + '：' + text.slice(0, 220));
      var data = JSON.parse(text);
      var msg = data.choices && data.choices[0] && data.choices[0].message;
      var content = msg && msg.content;
      if (!content) {
        if (msg && msg.reasoning_content) {
          throw new Error('模型把 token 用在了思考上，没有输出正文。请勾选「关闭思考」，或换 deepseek-chat 再试。');
        }
        throw new Error('模型没有返回内容');
      }
      out.innerHTML = formatAI(content);
    } catch (err) {
      out.textContent = '调用失败：' + (err.message || err) + '\n\n' + localReview();
    } finally {
      btn.disabled = false;
      btn.textContent = '再试一次';
    }
  }

  /* ------------------------------------------------------------------ Modal / Toast */
  function openModal(html) {
    var modal = $('#modal');
    modal.innerHTML = html;
    modal.classList.add('show');
    modal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
  }
  function closeModal() {
    var modal = $('#modal');
    modal.classList.remove('show');
    modal.setAttribute('aria-hidden', 'true');
    modal.innerHTML = '';
    document.body.style.overflow = '';
  }

  var toastTimer = 0;
  function toast(msg, tone) {
    var el = $('#toast');
    el.textContent = msg;
    el.classList.toggle('error', tone === 'error');
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2600);
  }

  /* ------------------------------------------------------------------ 事件 */
  function bind() {
    btnRun.addEventListener('click', function () { runAnalysis(); });
    $('#sampleSelect').addEventListener('change', function (e) {
      var v = e.target.value;
      if (v) { loadSample(v, true); e.target.value = ''; }
    });
    $('#btnUpload').addEventListener('click', function () { $('#fileUpload').click(); });
    $('#fileUpload').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (!f) return;
      var reader = new FileReader();
      reader.onload = function () {
        cm.setValue(String(reader.result || ''));
        state.result = null;
        state.fix = null;
        state.tab = 'issues';
        clearMissMarks();
        renderIntro();
        toast('已导入「' + f.name + '」，点开始体检');
        cm.focus();
      };
      reader.readAsText(f, 'utf-8');
      e.target.value = '';
    });
    $('#btnClear').addEventListener('click', function () {
      cm.setValue('');
      state.result = null;
      state.fix = null;
      clearMissMarks();
      renderIntro();
      cm.focus();
    });

    reportBody.addEventListener('click', function (e) {
      var el = e.target.closest('[data-act]');
      if (!el) return;
      var act = el.dataset.act;
      if (act === 'sample') { loadSample(el.dataset.sample, true); return; }
      if (act === 'goto') { gotoLine(Number(el.dataset.line)); return; }
      if (act === 'fix') { prepareFix(); return; }
      if (act === 'apply') { applyFix(); return; }
      if (act === 'copy') { copyReport(); return; }
      if (act === 'share') { showShareCard(); return; }
      if (act === 'markmiss') { markMissed(); return; }
      if (act === 'teacher') { exportTeacherReport(); return; }
      if (act === 'download') { downloadReport(); return; }
      if (act === 'ai') { openAIModal(); return; }
      if (act === 'tab') {
        state.tab = el.dataset.tab;
        $$('.tab', reportBody).forEach(function (t) { t.classList.toggle('active', t.dataset.tab === state.tab); });
        $$('.tab-panel', reportBody).forEach(function (p) { p.hidden = p.dataset.panel !== state.tab; });
      }
    });

    $('#modal').addEventListener('click', function (e) {
      if (e.target.closest('[data-close]')) closeModal();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeModal();
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); runAnalysis(); }
    });
  }

  function init() {
    initEditor();
    bind();
    btnRun.querySelector('span').textContent = '引擎加载中…';
    var params = new URLSearchParams(location.search);
    var sample = params.get('sample');
    var saved = loadSavedCode();
    if (sample) {
      loadSample(sample, params.get('run') === '1');
    } else if (saved.trim()) {
      cm.setValue(saved);
    } else {
      loadSample('buggy', false);
    }
    renderIntro();
    startLoadTimer();
    initEngine();

    if ('serviceWorker' in navigator &&
        (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('./sw.js').catch(function () {});
      });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
