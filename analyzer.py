"""
代码体检 · analyzer.py
在 Pyodide（浏览器内 CPython）里运行：AST 静态检查 + doctest/冒烟测试 + 评分 + 安全修复。
不依赖第三方库，输入输出都是 JSON，方便被前端调用。
"""
import ast
import builtins
import contextlib
import difflib
import doctest
import inspect
import io
import json
import re
import sys
import time
import traceback
import types

BUILTIN_NAMES = set(dir(builtins))

SEVERITY_PENALTY = {"high": 12, "medium": 7, "low": 3}
SEVERITY_ORDER = {"high": 0, "medium": 1, "low": 2}


def _snippet(src, line):
    lines = src.splitlines()
    if 1 <= line <= len(lines):
        return lines[line - 1].strip()[:160]
    return ""


def _issue(rule, title, severity, line, message, hint, fixable=False, col=0):
    return {
        "rule": rule,
        "title": title,
        "severity": severity,
        "line": int(line or 1),
        "col": int(col or 0),
        "message": message,
        "hint": hint,
        "fixable": bool(fixable),
    }


def _complexity(node):
    """粗略圈复杂度：函数体里的分支/循环/布尔运算。"""
    score = 1
    stack = list(ast.iter_child_nodes(node))
    while stack:
        child = stack.pop()
        if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            continue
        if isinstance(child, (ast.If, ast.For, ast.AsyncFor, ast.While, ast.ExceptHandler,
                              ast.IfExp, ast.Assert, ast.comprehension)):
            score += 1
        elif isinstance(child, ast.BoolOp):
            score += max(1, len(child.values) - 1)
        stack.extend(ast.iter_child_nodes(child))
    return score


def _is_mutable_default(node):
    if isinstance(node, (ast.List, ast.Dict, ast.Set)):
        return True
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in ("list", "dict", "set"):
        return True
    return False


def collect_issues(tree, src):
    issues = []
    used = set()
    for n in ast.walk(tree):
        if isinstance(n, ast.Name):
            used.add(n.id)
        elif isinstance(n, ast.Attribute):
            pass

    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            defaults = list(node.args.defaults) + [d for d in node.args.kw_defaults if d is not None]
            for d in defaults:
                if _is_mutable_default(d):
                    issues.append(_issue(
                        "mutable-default", "可变默认参数", "high", d.lineno,
                        "默认参数在函数定义时只创建一次，多次调用会共享同一个列表/字典，容易互相污染。",
                        "改成 None 作为默认值，在函数体里 if x is None: x = []。",
                        False, d.col_offset,
                    ))
            end = getattr(node, "end_lineno", node.lineno)
            if end - node.lineno > 40:
                issues.append(_issue(
                    "long-function", "函数过长", "low", node.lineno,
                    "函数有 %d 行，读起来和测试起来都费劲。" % (end - node.lineno + 1),
                    "按职责拆成几个小函数，每个函数只做一件事。",
                    False, node.col_offset,
                ))
            cx = _complexity(node)
            if cx > 10:
                issues.append(_issue(
                    "complexity", "圈复杂度偏高", "medium", node.lineno,
                    "函数 %s 的圈复杂度约为 %d（>10），分支多、容易漏测。" % (node.name, cx),
                    "用提前 return、拆分函数或表驱动来降低分支。",
                    False, node.col_offset,
                ))
            if node.name in BUILTIN_NAMES:
                issues.append(_issue(
                    "shadow-builtin", "覆盖了内置名称", "low", node.lineno,
                    "函数名 %s 和 Python 内置名称重名，会让调用方困惑。" % node.name,
                    "换一个更具体的名字。",
                    False, node.col_offset,
                ))

        if isinstance(node, ast.Compare):
            for op, comp in zip(node.ops, node.comparators):
                if isinstance(comp, ast.Constant) and comp.value is None and isinstance(op, (ast.Eq, ast.NotEq)):
                    issues.append(_issue(
                        "compare-none", "用 == 比较 None", "medium", node.lineno,
                        "比较 None 应该用 is / is not，== 可能被自定义 __eq__ 影响。",
                        "把 == None 改成 is None，!= None 改成 is not None。",
                        True, node.col_offset,
                    ))
                if isinstance(op, (ast.Is, ast.IsNot)) and isinstance(comp, ast.Constant) and isinstance(comp.value, (str, int, float)):
                    issues.append(_issue(
                        "is-literal", "用 is 比较字面量", "low", node.lineno,
                        "is 比较的是对象身份，字符串/数字的缓存行为不保证，结果不稳定。",
                        "把 is 改成 ==。",
                        True, node.col_offset,
                    ))
                if isinstance(comp, ast.Constant) and isinstance(comp.value, bool) and isinstance(op, (ast.Eq, ast.NotEq)):
                    issues.append(_issue(
                        "compare-bool", "和 True/False 比较", "low", node.lineno,
                        "if x == True 不如直接写 if x。",
                        "直接用 if x 或 if not x。",
                        False, node.col_offset,
                    ))

        if isinstance(node, ast.ExceptHandler):
            if node.type is None:
                issues.append(_issue(
                    "bare-except", "裸 except", "medium", node.lineno,
                    "裸 except 会连 KeyboardInterrupt、SystemExit 一起吞掉，出问题时很难排查。",
                    "改成 except Exception:，并记录错误。",
                    True, node.col_offset,
                ))
            elif len(node.body) == 1 and isinstance(node.body[0], ast.Pass):
                issues.append(_issue(
                    "silent-except", "异常被静默吞掉", "medium", node.lineno,
                    "except 里只有 pass，出错时没有任何痕迹。",
                    "至少 logging.exception(...) 或 print 一下。",
                    False, node.col_offset,
                ))

        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in ("eval", "exec"):
            issues.append(_issue(
                "eval-exec", "使用了 eval/exec", "high", node.lineno,
                "eval/exec 会执行任意字符串，输入不可信时有安全风险。",
                "用 ast.literal_eval 或明确的解析逻辑替代。",
                False, node.col_offset,
            ))

        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "range" and node.args:
            arg = node.args[0]
            if isinstance(arg, ast.Call) and isinstance(arg.func, ast.Name) and arg.func.id == "len":
                issues.append(_issue(
                    "range-len", "range(len(...)) 反模式", "low", node.lineno,
                    "同时按下标和元素遍历时，enumerate 更清晰也更不容易越界。",
                    "for i, x in enumerate(items): ...",
                    False, node.col_offset,
                ))

        if isinstance(node, (ast.Import, ast.ImportFrom)):
            for alias in node.names:
                name = (alias.asname or alias.name).split(".")[0]
                if name not in used and name != "*":
                    issues.append(_issue(
                        "unused-import", "未使用的 import", "low", node.lineno,
                        "导入了 %s 但后面没有用到，增加阅读负担。" % name,
                        "删掉这行 import。",
                        False, node.col_offset,
                    ))

    # 去重（同一行同规则只报一次）
    seen = set()
    unique = []
    for it in issues:
        key = (it["rule"], it["line"])
        if key in seen:
            continue
        seen.add(key)
        unique.append(it)
    unique.sort(key=lambda x: (SEVERITY_ORDER.get(x["severity"], 9), x["line"]))
    return unique


def _sample_value(annotation, default):
    if default is not inspect._empty:
        return default, True
    if annotation is int:
        return 2, True
    if annotation is float:
        return 1.5, True
    if annotation is str:
        return "abc", True
    if annotation is bool:
        return True, True
    if annotation is list:
        return [], True
    if annotation is dict:
        return {}, True
    if annotation is tuple:
        return (1, 2), True
    return None, False


def _timeout_call(fn, seconds=3.0):
    start = time.time()
    old = sys.gettrace()

    def tracer(frame, event, arg):
        if time.time() - start > seconds:
            raise TimeoutError("执行超过 %.0f 秒，已中断" % seconds)
        return tracer

    try:
        sys.settrace(tracer)
        return fn(), None
    except BaseException as exc:  # noqa: BLE001
        return None, exc
    finally:
        sys.settrace(old)


def run_tests(tree, src):
    tests = []
    module = types.ModuleType("user_code")
    module.__dict__["__builtins__"] = builtins
    out = io.StringIO()

    def do_exec():
        exec(compile(tree, "<user_code>", "exec"), module.__dict__)

    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            _, err = _timeout_call(do_exec)
        if err is not None:
            raise err
    except BaseException as exc:  # noqa: BLE001
        detail = "".join(traceback.format_exception_only(type(exc), exc)).strip()
        tests.append({"kind": "import", "name": "模块导入", "status": "fail", "detail": detail})
        return tests, out.getvalue()

    # doctest
    try:
        finder = doctest.DocTestFinder()
        runner = doctest.DocTestRunner(verbose=False)
        buf = io.StringIO()
        cases = [t for t in finder.find(module) if t.examples]
        if cases:
            for case in cases:
                runner.run(case, out=buf.write)
            failed = runner.failures
            tests.append({
                "kind": "doctest",
                "name": "doctest 文档示例",
                "status": "pass" if failed == 0 else "fail",
                "detail": ("全部通过" if failed == 0 else "失败 %d 个示例\n%s" % (failed, buf.getvalue()[-1200:])),
            })
    except BaseException as exc:  # noqa: BLE001
        tests.append({"kind": "doctest", "name": "doctest 文档示例", "status": "error", "detail": str(exc)})

    # 冒烟测试：能自动构造参数的就调用一次，看会不会抛异常
    for name, fn in sorted(module.__dict__.items()):
        if not inspect.isfunction(fn) or fn.__module__ != "user_code":
            continue
        try:
            sig = inspect.signature(fn)
        except (TypeError, ValueError):
            continue
        args = []
        ok = True
        for p in sig.parameters.values():
            if p.kind in (p.VAR_POSITIONAL, p.VAR_KEYWORD):
                ok = False
                break
            val, made = _sample_value(p.annotation, p.default)
            if not made:
                ok = False
                break
            args.append(val)
        if not ok:
            tests.append({"kind": "smoke", "name": "%s(...)" % name, "status": "skip", "detail": "参数无法自动构造，跳过"})
            continue
        try:
            _, err = _timeout_call(lambda: fn(*args))
            if err is None:
                tests.append({"kind": "smoke", "name": "%s(%s)" % (name, ", ".join(repr(a) for a in args)), "status": "pass", "detail": "正常返回"})
            else:
                tests.append({
                    "kind": "smoke",
                    "name": "%s(%s)" % (name, ", ".join(repr(a) for a in args)),
                    "status": "fail",
                    "detail": "".join(traceback.format_exception_only(type(err), err)).strip()[:400],
                })
        except BaseException as exc:  # noqa: BLE001
            tests.append({"kind": "smoke", "name": "%s(...)" % name, "status": "error", "detail": str(exc)[:300]})

    return tests, out.getvalue()


def analyze(src):
    result = {
        "ok": True,
        "syntax": None,
        "score": 0,
        "grade": "—",
        "issues": [],
        "tests": [],
        "metrics": {"loc": len(src.splitlines()), "functions": 0, "max_complexity": 0},
        "stdout": "",
    }
    try:
        tree = ast.parse(src)
    except SyntaxError as exc:
        result["ok"] = False
        result["syntax"] = {
            "line": exc.lineno or 1,
            "col": exc.offset or 0,
            "message": "%s: %s" % (type(exc).__name__, exc.msg),
        }
        result["grade"] = "F"
        result["issues"] = [_issue(
            "syntax", "语法错误", "high", exc.lineno or 1,
            "代码无法解析：%s" % exc.msg, "先修掉这一行再体检。", False, exc.offset or 0,
        )]
        return json.dumps(result, ensure_ascii=False)

    issues = collect_issues(tree, src)
    funcs = [n for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))]
    result["metrics"] = {
        "loc": len(src.splitlines()),
        "functions": len(funcs),
        "max_complexity": max([_complexity(f) for f in funcs], default=0),
    }

    tests, stdout = [], ""
    try:
        tests, stdout = run_tests(tree, src)
    except BaseException as exc:  # noqa: BLE001
        tests = [{"kind": "error", "name": "测试执行", "status": "error", "detail": str(exc)[:400]}]
    result["tests"] = tests
    result["stdout"] = stdout[-2000:]

    score = 100
    for it in issues:
        score -= SEVERITY_PENALTY.get(it["severity"], 3)
    failed = sum(1 for t in tests if t["status"] in ("fail", "error"))
    score -= min(30, failed * 8)
    if result["metrics"]["max_complexity"] > 10:
        score -= 5
    score = max(0, min(100, score))
    result["score"] = score
    result["grade"] = "A" if score >= 90 else "B" if score >= 75 else "C" if score >= 60 else "D"
    result["issues"] = issues
    return json.dumps(result, ensure_ascii=False)


def autofix(src):
    """只做安全的文本级修复，返回新代码 + diff + 修复项。"""
    lines = src.splitlines(keepends=True)
    fixed_lines = []
    kinds = []

    for line in lines:
        new = line
        if re.search(r"==\s*None\b", new):
            new = re.sub(r"==\s*None\b", "is None", new)
            kinds.append("compare-none")
        if re.search(r"!=\s*None\b", new):
            new = re.sub(r"!=\s*None\b", "is not None", new)
            kinds.append("compare-none")
        if re.match(r"^(\s*)except\s*:", new):
            new = re.sub(r"^(\s*)except\s*:", r"\1except Exception:", new)
            kinds.append("bare-except")
        if re.search(r"\bis\s+([\"'])[^\"']*\1", new):
            new = re.sub(r"\bis\s+([\"'])([^\"']*)\1", r"== \1\2\1", new)
            kinds.append("is-literal")
        if re.search(r"\bis\s+-?\d+(\.\d+)?\b", new):
            new = re.sub(r"\bis\s+(-?\d+(?:\.\d+)?)\b", r"== \1", new)
            kinds.append("is-literal")
        fixed_lines.append(new)

    fixed = "".join(fixed_lines)
    diff = "".join(difflib.unified_diff(
        src.splitlines(True), fixed.splitlines(True),
        fromfile="原代码", tofile="修复后", n=2,
    ))
    return json.dumps({
        "source": fixed,
        "diff": diff,
        "changed": len(kinds),
        "kinds": sorted(set(kinds)),
    }, ensure_ascii=False)
