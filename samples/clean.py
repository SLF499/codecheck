"""一个写得比较规范的示例：满分代码长什么样。"""


def add(a: int, b: int) -> int:
    """返回两个整数的和。

    >>> add(1, 2)
    3
    >>> add(-1, 1)
    0
    """
    return a + b


def average(scores: list) -> float:
    """求平均分，空列表返回 0。"""
    if not scores:
        return 0.0
    return round(sum(scores) / len(scores), 1)


def grade(score: int) -> str:
    """按分数返回等级。"""
    if score >= 90:
        return "A"
    if score >= 60:
        return "B"
    return "C"


def main() -> None:
    print(average([80, 90, 100]))


if __name__ == "__main__":
    main()
