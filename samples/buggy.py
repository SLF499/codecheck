import os
import random


def add_student(name, scores=[]):
    scores.append(80)
    return {"name": name, "scores": scores}


def average(scores: list) -> float:
    if scores == None:
        return 0.0
    if len(scores) == 0:
        return 0.0
    total = 0
    for i in range(len(scores)):
        total += scores[i]
    return round(total / len(scores), 1)


def grade(score: int) -> str:
    if score >= 90:
        return "A"
    elif score >= 60:
        return "B"
    else:
        return "C"


def load_scores(path):
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except:
        return ""


def calculate(expr):
    return eval(expr)


def summarize(students):
    if students == None:
        return "无数据"
    lines = []
    for s in students:
        if s == "x":
            continue
        if s is "x":
            continue
        lines.append(str(s))
    if len(lines) > 10:
        lines = lines[:10]
    return " / ".join(lines)
