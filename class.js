/*!
 * 班级体检 · class.js
 * 纯前端汇总学生导出的 JSON 报告：KPI、分数分布、高频问题、热力图、学生明细。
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
  var SEV_ORDER = { high: 0, medium: 1, low: 2 };
  var SEV_LABEL = { high: '高', medium: '中', low: '低' };
  var RULE_TITLE = {
    'mutable-default': '可变默认参数',
    'eval-exec': 'eval / exec',
    'compare-none': '== 比较 None',
    'bare-except': '裸 except',
    'silent-except': '静默吞异常',
    'complexity': '圈复杂度偏高',
    'range-len': 'range(len(...))',
    'unused-import': '未使用 import',
    'long-function': '函数过长',
    'shadow-builtin': '覆盖内置名',
    'is-literal': 'is 比较字面量',
    'compare-bool': '和 True/False 比较'
  };

  var state = { students: [], className: '我的班级', focusRule: null };

  function toast(msg) {
    var el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.classList.remove('show'); }, 2400);
  }

  function openModal(html) {
    var m = $('#modal');
    m.innerHTML = html;
    m.classList.add('show');
    m.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
  }
  function closeModal() {
    var m = $('#modal');
    m.classList.remove('show');
    m.setAttribute('aria-hidden', 'true');
    m.innerHTML = '';
    document.body.style.overflow = '';
  }

  function normalizeReport(obj, fallbackName) {
    if (!obj || typeof obj !== 'object') return null;
    var name = String(obj.student || obj.name || fallbackName || '匿名').slice(0, 24);
    var score = Math.max(0, Math.min(100, Number(obj.score) || 0));
    var issues = Array.isArray(obj.issues) ? obj.issues.filter(function (i) { return i && i.rule; }) : [];
    var tests = Array.isArray(obj.tests) ? obj.tests : [];
    var cov = obj.coverage && typeof obj.coverage.pct === 'number' ? obj.coverage.pct : 0;
    return {
      student: name,
      score: score,
      issues: issues,
      tests: tests,
      coverage: { pct: Math.max(0, Math.min(100, Math.round(cov))) }
    };
  }

  function flatten(obj, fallbackName) {
    if (Array.isArray(obj)) {
      var out = [];
      obj.forEach(function (o) { out = out.concat(flatten(o, fallbackName)); });
      return out;
    }
    if (obj && Array.isArray(obj.students)) {
      return obj.students.map(function (s) { return normalizeReport(s, fallbackName); }).filter(Boolean);
    }
    var one = normalizeReport(obj, fallbackName);
    return one ? [one] : [];
  }

  function addReports(reports, className) {
    var map = {};
    state.students.forEach(function (s) { map[s.student] = s; });
    reports.forEach(function (r) { if (r) map[r.student] = r; });
    state.students = Object.keys(map).map(function (k) { return map[k]; });
    if (className) state.className = className;
    if (!state.students.length) { toast('没有识别到有效的报告'); return; }
    render();
    toast('已汇总 ' + state.students.length + ' 份报告');
  }

  function loadFiles(files) {
    var list = Array.prototype.slice.call(files || []);
    if (!list.length) return;
    Promise.all(list.map(function (f) {
      return f.text().then(function (text) {
        try {
          return { name: f.name.replace(/\.json$/i, ''), data: JSON.parse(text) };
        } catch (e) {
          return null;
        }
      }).catch(function () { return null; });
    })).then(function (arr) {
      var reports = [];
      var bad = 0;
      arr.forEach(function (x) {
        if (!x) { bad++; return; }
        reports = reports.concat(flatten(x.data, x.name));
      });
      if (!reports.length) { toast('没有识别到有效的 JSON 报告'); return; }
      addReports(reports, null);
      if (bad) toast('有 ' + bad + ' 个文件解析失败，已跳过');
    });
  }

  function loadDemo() {
    fetch('class-demo.json', { cache: 'no-cache' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (data) {
        state.students = [];
        state.className = data.class || '示例班级';
        addReports((data.students || []).map(function (s) { return normalizeReport(s, null); }).filter(Boolean), state.className);
      })
      .catch(function (err) { toast('示例加载失败：' + err.message); });
  }

  function scoreClass(score) {
    return score >= 75 ? 'high' : score >= 60 ? 'mid' : 'low';
  }

  function applyFocus() {
    var rule = state.focusRule;
    $$('.rule-row').forEach(function (r) { r.classList.toggle('focus', !!rule && r.dataset.rule === rule); });
    $$('.st-row').forEach(function (r) {
      if (r.classList.contains('head')) return;
      var has = !!rule && (',' + (r.dataset.rules || '') + ',').indexOf(',' + rule + ',') !== -1;
      r.classList.toggle('dim', !!rule && !has);
      r.classList.toggle('hl', !!rule && has);
    });
    $$('.heat-cell').forEach(function (c) {
      var has = !!rule && c.dataset.rule === rule;
      c.classList.toggle('dim', !!rule && !has);
      c.classList.toggle('hl', !!has);
    });
  }

  function render() {
    var students = state.students.slice().sort(function (a, b) { return b.score - a.score; });
    $('#emptyView').hidden = true;
    $('#dashboard').hidden = false;
    $('#className').textContent = state.className;
    var avg = students.reduce(function (a, s) { return a + s.score; }, 0) / students.length;
    var pass = students.filter(function (s) { return s.score >= 60; }).length;
    var avgCov = students.reduce(function (a, s) { return a + s.coverage.pct; }, 0) / students.length;
    var totalIssues = students.reduce(function (a, s) { return a + s.issues.length; }, 0);
    var failed = students.reduce(function (a, s) {
      return a + s.tests.filter(function (t) { return t.status === 'fail' || t.status === 'error'; }).length;
    }, 0);
    var passRate = Math.round(pass / students.length * 100);

    $('#classMeta').textContent = students.length + ' 人 · ' + totalIssues + ' 个问题 · ' +
      failed + ' 个失败测试 · 生成于 ' + new Date().toLocaleString('zh-CN');

    $('#kpis').innerHTML =
      '<div class="kpi"><span>学生人数</span><b>' + students.length + '</b><i>人</i></div>' +
      '<div class="kpi"><span>平均分</span><b class="lime">' + avg.toFixed(1) + '</b><i>/ 100</i></div>' +
      '<div class="kpi"><span>及格率（≥60）</span><b class="' + (passRate >= 80 ? 'green' : 'amber') + '">' + passRate + '%</b><i>' + pass + '/' + students.length + '</i></div>' +
      '<div class="kpi"><span>平均覆盖率</span><b class="' + (avgCov >= 70 ? 'green' : 'amber') + '">' + Math.round(avgCov) + '%</b></div>';

    // 分数分布
    var buckets = [
      { label: '90–100', min: 90, max: 100, cls: 'b4' },
      { label: '75–89', min: 75, max: 89.99, cls: 'b3' },
      { label: '60–74', min: 60, max: 74.99, cls: 'b2' },
      { label: '0–59', min: 0, max: 59.99, cls: 'b1' }
    ];
    var maxCount = Math.max.apply(null, buckets.map(function (b) {
      return students.filter(function (s) { return s.score >= b.min && s.score <= b.max; }).length;
    }).concat([1]));
    $('#distSub').textContent = '及格 ' + pass + ' / ' + students.length;
    $('#scoreDist').innerHTML = '<div class="dist-grid">' + buckets.map(function (b) {
      var n = students.filter(function (s) { return s.score >= b.min && s.score <= b.max; }).length;
      return '<div class="dist-tile ' + b.cls + '">' +
        '<span>' + b.label + '</span><b>' + n + '</b>' +
        '<i style="width:' + (n / maxCount * 100) + '%"></i></div>';
    }).join('') + '</div>';

    // 高频问题
    var rules = {};
    students.forEach(function (s) {
      var seen = {};
      s.issues.forEach(function (it) {
        var r = it.rule;
        if (!rules[r]) rules[r] = { rule: r, title: it.title || RULE_TITLE[r] || r, count: 0, people: 0 };
        rules[r].count++;
        if (!seen[r]) { rules[r].people++; seen[r] = true; }
      });
    });
    var ruleList = Object.keys(rules).map(function (k) { return rules[k]; })
      .sort(function (a, b) { return b.people - a.people || b.count - a.count; });
    var maxRule = Math.max.apply(null, ruleList.map(function (r) { return r.people; }).concat([1]));
    $('#topRules').innerHTML = ruleList.slice(0, 7).map(function (r) {
      return '<div class="rule-row" data-rule="' + esc(r.rule) + '" title="点击高亮相关学生">' +
        '<div class="rule-line"><span>' + esc(r.title) + '</span><b>' + r.people + ' 人 · ' + r.count + ' 次</b></div>' +
        '<div class="rule-bar"><i style="width:' + (r.people / maxRule * 100) + '%"></i></div></div>';
    }).join('') || '<p class="empty-state">还没有问题数据。</p>';

    var lowest = students[students.length - 1];
    var lowCov = students.slice().sort(function (a, b) { return a.coverage.pct - b.coverage.pct; })[0];
    var top = ruleList[0];
    $('#classInsight').innerHTML = top
      ? '<span class="insight-tag">班级诊断</span>' +
        '<p>最薄弱的是 <b>' + esc(top.title) + '</b>：' + top.people + '/' + students.length +
        ' 人中招，共 ' + top.count + ' 次。建议下次课用 10 分钟讲这个点，并让相关同学重跑一遍体检。</p>' +
        '<p>最低分：<b>' + esc(lowest.student) + '（' + lowest.score + '）</b>；覆盖率最低：<b>' +
        esc(lowCov.student) + '（' + lowCov.coverage.pct + '%）</b>。点规则行或热力图格子可以继续下钻。</p>'
      : '<span class="insight-tag">班级诊断</span><p>还没有问题数据。</p>';

    // 热力图（前 8 类问题 × 学生）
    var heatRules = ruleList.slice(0, 8);
    var cols = 'minmax(112px, 150px) repeat(' + students.length + ', minmax(32px, 1fr))';
    var html = '<div class="heat-corner">问题 \\ 学生</div>' +
      students.map(function (s) { return '<div class="heat-name" title="' + esc(s.student) + '">' + esc(s.student.slice(0, 3)) + '</div>'; }).join('');
    heatRules.forEach(function (r) {
      html += '<div class="heat-rule" title="' + esc(r.title) + '">' + esc(r.title) + '</div>';
      students.forEach(function (s) {
        var n = s.issues.filter(function (it) { return it.rule === r.rule; }).length;
        var lvl = n >= 3 ? 'l3' : n === 2 ? 'l2' : n === 1 ? 'l1' : '';
        html += '<div class="heat-cell ' + lvl + '" data-rule="' + esc(r.rule) + '" data-index="' + students.indexOf(s) + '" title="' + esc(s.student + ' · ' + r.title + ' ×' + n) + '">' + (n || '') + '</div>';
      });
    });
    var heat = $('#heatmap');
    heat.style.gridTemplateColumns = cols;
    heat.innerHTML = html;

    // 学生表格
    var head = '<div class="st-row head"><span>学生</span><span>分数</span><span>问题</span><span>失败测试</span><span>覆盖率</span><span>主要问题</span></div>';
    $('#studentTable').innerHTML = head + students.map(function (s, i) {
      var fails = s.tests.filter(function (t) { return t.status === 'fail' || t.status === 'error'; }).length;
      var main = s.issues.length ? s.issues[0].title : '—';
      return '<button class="st-row" type="button" data-index="' + i + '" data-rules="' + esc(s.issues.map(function (x) { return x.rule; }).join(',')) + '">' +
        '<span class="st-name">' + esc(s.student) + '</span>' +
        '<span class="st-score ' + scoreClass(s.score) + '">' + s.score + '</span>' +
        '<span class="st-dim">' + s.issues.length + '</span>' +
        '<span class="st-dim">' + fails + '</span>' +
        '<span class="st-dim">' + s.coverage.pct + '%</span>' +
        '<span class="st-issue">' + esc(main) + '</span>' +
        '</button>';
    }).join('');
    applyFocus();
  }

  function openDetail(index) {
    var s = state.students.slice().sort(function (a, b) { return b.score - a.score; })[index];
    if (!s) return;
    var fails = s.tests.filter(function (t) { return t.status === 'fail' || t.status === 'error'; }).length;
    var issues = s.issues.slice().sort(function (a, b) {
      return (SEV_ORDER[a.severity] || 9) - (SEV_ORDER[b.severity] || 9) || (a.line || 0) - (b.line || 0);
    });
    var issueHtml = issues.length ? issues.map(function (it) {
      return '<div class="issue ' + (it.severity || 'low') + '">' +
        '<div class="issue-top"><span class="sev-badge ' + (it.severity || 'low') + '">' + (SEV_LABEL[it.severity] || '低') + '</span>' +
        '<span class="issue-title">' + esc(it.title || RULE_TITLE[it.rule] || it.rule) + '</span>' +
        '<span class="issue-line">L' + (it.line || 1) + '</span></div>' +
        '<p class="issue-msg">' + esc(it.message || '') + '</p></div>';
    }).join('') : '<p class="empty-state">没有发现问题。</p>';

    openModal(
      '<div class="modal-bg" data-close></div>' +
      '<div class="modal-panel">' +
        '<div class="modal-head"><h2>' + esc(s.student) + '</h2><button class="modal-close" type="button" data-close>✕</button></div>' +
        '<div class="detail-kpis">' +
          '<div><span>分数</span><b style="color:' + (s.score >= 75 ? 'var(--green)' : s.score >= 60 ? 'var(--amber)' : 'var(--red)') + '">' + s.score + '</b></div>' +
          '<div><span>问题</span><b>' + s.issues.length + '</b></div>' +
          '<div><span>覆盖率</span><b>' + s.coverage.pct + '%</b></div>' +
        '</div>' +
        '<p class="desc" style="margin:0 0 10px">失败测试：' + fails + ' 个 · 测试总计：' + s.tests.length + ' 项</p>' +
        '<div class="issue-list">' + issueHtml + '</div>' +
      '</div>'
    );
  }

  function downloadFile(name, content, mime) {
    var blob = new Blob([content], { type: mime });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
  }

  function exportClass() {
    var students = state.students.slice().sort(function (a, b) { return b.score - a.score; });
    if (!students.length) return;
    var avg = (students.reduce(function (a, s) { return a + s.score; }, 0) / students.length).toFixed(1);
    var pass = students.filter(function (s) { return s.score >= 60; }).length;
    var rows = students.map(function (s) {
      return '<tr><td>' + esc(s.student) + '</td><td>' + s.score + '</td><td>' + s.issues.length + '</td><td>' + s.coverage.pct + '%</td><td>' +
        esc(s.issues.length ? s.issues[0].title : '—') + '</td></tr>';
    }).join('');
    var html = '<!doctype html><meta charset="utf-8"><title>班级体检报告</title>' +
      '<style>body{font:14px/1.7 -apple-system,"Microsoft YaHei",sans-serif;max-width:900px;margin:40px auto;padding:0 20px;color:#1b2430}' +
      'h1{font-size:26px;margin-bottom:4px}table{width:100%;border-collapse:collapse;margin-top:20px}th,td{border-bottom:1px solid #e5e7eb;padding:8px;text-align:left;font-size:13px}' +
      'th{color:#667;font-weight:500}.meta{color:#667}</style>' +
      '<h1>' + esc(state.className) + ' · 代码体检报告</h1>' +
      '<p class="meta">' + new Date().toLocaleString('zh-CN') + ' · ' + students.length + ' 人 · 平均 ' + avg + ' 分 · 及格 ' + pass + '/' + students.length + '</p>' +
      '<table><thead><tr><th>学生</th><th>分数</th><th>问题</th><th>覆盖率</th><th>主要问题</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<p class="meta">由「代码体检」班级视图生成</p>';
    downloadFile('班级体检-' + new Date().toISOString().slice(0, 10) + '.html', html, 'text/html;charset=utf-8');
    toast('班级报告已导出');
  }

  function bind() {
    $('#fileInput').addEventListener('change', function (e) {
      loadFiles(e.target.files);
      e.target.value = '';
    });
    $('#btnPick').addEventListener('click', function (e) { e.stopPropagation(); $('#fileInput').click(); });
    var dz = $('#dropzone');
    dz.addEventListener('click', function () { $('#fileInput').click(); });
    ['dragenter', 'dragover'].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add('drag'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove('drag'); });
    });
    dz.addEventListener('drop', function (e) { loadFiles(e.dataTransfer.files); });
    document.addEventListener('dragover', function (e) { e.preventDefault(); });
    document.addEventListener('drop', function (e) { e.preventDefault(); });

    $('#btnDemo').addEventListener('click', loadDemo);
    $('#btnDemoTop').addEventListener('click', loadDemo);
    $('#btnImport').addEventListener('click', function () { $('#fileInput').click(); });
    $('#btnExport').addEventListener('click', exportClass);

    $('#studentTable').addEventListener('click', function (e) {
      var row = e.target.closest('[data-index]');
      if (row) openDetail(Number(row.dataset.index));
    });
    $('#topRules').addEventListener('click', function (e) {
      var row = e.target.closest('[data-rule]');
      if (!row) return;
      var rule = row.dataset.rule;
      state.focusRule = state.focusRule === rule ? null : rule;
      applyFocus();
      toast(state.focusRule ? '已高亮「' + row.textContent.trim().split(' ')[0] + '」相关学生' : '已取消高亮');
    });
    $('#heatmap').addEventListener('click', function (e) {
      var cell = e.target.closest('[data-index]');
      if (cell && cell.dataset.index !== undefined) openDetail(Number(cell.dataset.index));
    });
    $('#modal').addEventListener('click', function (e) {
      if (e.target.closest('[data-close]')) closeModal();
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeModal(); });
  }

  bind();
})();
