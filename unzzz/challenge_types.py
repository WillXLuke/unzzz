"""Typed wake-up challenges: maths, text, multiple choice, colour, pattern."""

from __future__ import annotations

import json
import secrets
from typing import Any

from .schedule import (
    CHALLENGE_PARAMS,
    CHALLENGE_TYPES,
    CUSTOM_TYPES,
    QUESTION_KINDS,
    answers_match,
    make_question,
    normalize_text_answer,
)

TYPE_LABELS = {
    "math": "Generated maths",
    "text": "Text question",
    "choice": "Multiple choice",
    "random_choice": "Random multiple choice",
    "color": "Colour match",
    "pattern": "Pattern paint",
    "hold": "Button hold",
    "typing": "Typing test",
    "dice": "Roll dice",
    "game2048": "2048",
    "snake": "Snake",
    "whac": "Whac-A-Mole",
    "dino": "Dino run",
    "simon": "Simon Says",
    "tileflip": "Tile flip",
    "stroop": "Stroop test",
    "schulte": "Schulte grid",
    "lightsout": "Lights Out",
    "minisudoku": "Mini Sudoku",
    "slidepuzzle": "Sliding puzzle",
    "breakout": "Brick breaker",
    "flappy": "Flappy tap",
    "sortbars": "Sort bars",
    "rhythm": "Rhythm tap",
    "sliders": "Slider mix",
}
COLORS = [
    {"key": "red", "name": "Red", "hex": "#ff5c5c"},
    {"key": "orange", "name": "Orange", "hex": "#ff9f43"},
    {"key": "yellow", "name": "Yellow", "hex": "#ffe066"},
    {"key": "lime", "name": "Lime", "hex": "#c8ff5e"},
    {"key": "green", "name": "Green", "hex": "#4ade80"},
    {"key": "teal", "name": "Teal", "hex": "#2dd4bf"},
    {"key": "cyan", "name": "Cyan", "hex": "#67e8f9"},
    {"key": "blue", "name": "Blue", "hex": "#60a5fa"},
    {"key": "indigo", "name": "Indigo", "hex": "#818cf8"},
    {"key": "violet", "name": "Violet", "hex": "#c084fc"},
    {"key": "pink", "name": "Pink", "hex": "#f472b6"},
    {"key": "brown", "name": "Brown", "hex": "#b08968"},
]

_rng = secrets.SystemRandom()


def _choice_options(raw: Any) -> list[str]:
    if not isinstance(raw, list):
        return []
    return [str(x).strip() for x in raw if str(x).strip()]


def parse_question(row: dict) -> dict:
    try:
        options = json.loads(row.get("options") or "[]")
    except (TypeError, ValueError):
        options = []
    return {
        "id": int(row["id"]),
        "question": row["question"],
        "answer": row["answer"],
        "kind": row.get("kind") or "text",
        "options": _choice_options(options),
        "created_at": row.get("created_at"),
    }


def question_to_spec(row: dict) -> dict:
    kind = row.get("kind") or "text"
    options = parse_question(row)["options"]
    payload = {"options": options} if kind == "choice" else {}
    return {
        "challenge_type": kind,
        "answer_type": kind,
        "question": row["question"],
        "answer": row["answer"],
        "payload": payload,
        "question_id": int(row["id"]),
    }


def _math(difficulty: str) -> dict:
    question, answer = make_question(difficulty)
    return {
        "challenge_type": "math",
        "answer_type": "number",
        "question": question,
        "answer": answer,
        "payload": {},
        "question_id": None,
    }


def _color(difficulty: str) -> dict:
    options = _rng.sample(COLORS, 4)
    target = _rng.choice(options)
    payload = {
        "target": {"key": target["key"], "name": target["name"], "hex": target["hex"]},
        "options": [
            {"key": c["key"], "name": c["name"], "hex": c["hex"]} for c in options
        ],
    }
    return {
        "challenge_type": "color",
        "answer_type": "color",
        "question": "Tap the swatch that matches the target.",
        "answer": target["key"],
        "payload": payload,
        "question_id": None,
    }


def _pattern(difficulty: str, size: int = 3) -> dict:
    size = size if size in (3, 6, 9) else 3
    count = {3: 4, 6: 8, 9: 12}.get(size, 4)
    target = sorted(_rng.sample(range(size * size), count))
    return {
        "challenge_type": "pattern",
        "answer_type": "pattern",
        "question": f"Paint the highlighted {size}×{size} pattern.",
        "answer": json.dumps(target),
        "payload": {"size": size, "target": target},
        "question_id": None,
    }


PHRASES = [
    "the quiet morning train waits beside the open gate",
    "seven blue birds landed softly on the garden wall",
    "my alarm clock finally learned to keep a secret",
    "warm bread and strong coffee are waiting downstairs",
    "the sleepy cat refused to move from the sunny chair",
    "a small green boat drifted past the old stone bridge",
    "the kitchen radio played a song about rainy days",
    "three golden leaves spun slowly across the empty road",
    "the morning sky looked like a fresh sheet of paper",
    "we packed apples bread and cheese for the long walk",
]


def _hold() -> dict:
    seconds = 5
    return {
        "challenge_type": "hold",
        "answer_type": "hold",
        "question": f"Press and hold the button for {seconds} seconds.",
        "answer": "held",
        "payload": {"seconds": seconds},
        "question_id": None,
    }


def _typing() -> dict:
    phrase = _rng.choice(PHRASES)
    return {
        "challenge_type": "typing",
        "answer_type": "text",
        "question": "Type this phrase exactly:",
        "answer": phrase,
        "payload": {"phrase": phrase, "max_words": 15},
        "question_id": None,
    }


def _dice() -> dict:
    target = _rng.randint(1, 6)
    return {
        "challenge_type": "dice",
        "answer_type": "dice",
        "question": f"Roll a six-sided die and get {target}.",
        "answer": str(target),
        "payload": {"target": target, "max_tries": 5},
        "question_id": None,
    }


def _resolve_param(kind: str, value: Any, default: int | None = None) -> int:
    cfg = CHALLENGE_PARAMS.get(kind) or {}
    fallback = cfg.get("default", default)
    if value is None:
        return int(fallback)
    if isinstance(value, bool):
        return int(fallback)
    try:
        number = int(value)
    except (TypeError, ValueError):
        return int(fallback)
    if "options" in cfg:
        return number if number in cfg["options"] else int(fallback)
    if "min" in cfg and not (cfg["min"] <= number <= cfg["max"]):
        return int(fallback)
    return number


def _simple_game(kind: str, target: int, question: str) -> dict:
    return {
        "challenge_type": kind,
        "answer_type": "game",
        "question": question,
        "answer": str(target),
        "payload": {"target": target},
        "question_id": None,
    }


def _snake(param: Any = None) -> dict:
    target = _resolve_param("snake", param, 10)
    return _simple_game("snake", target, f"Eat {target} apples in Snake.")


def _whac(param: Any = None) -> dict:
    target = _resolve_param("whac", param, 10)
    return _simple_game("whac", target, f"Hit {target} moles.")


def _dino(param: Any = None) -> dict:
    target = _resolve_param("dino", param, 15)
    return _simple_game("dino", target, f"Jump over {target} obstacles.")


def _game2048(param: Any = None) -> dict:
    target = _resolve_param("game2048", param, 128)
    return {
        "challenge_type": "game2048",
        "answer_type": "game",
        "question": f"Reach the {target} tile in 2048.",
        "answer": str(target),
        "payload": {"target": target, "size": 4},
        "question_id": None,
    }


# --------------------------------------------------------------- minigames
_SIMON_LENGTHS = {"easy": 4, "normal": 5, "hard": 6}
_STROOP_COLORS = ("red", "orange", "yellow", "green", "blue", "violet")
_TILE_SYMBOLS = ("●", "■", "▲", "◆", "★", "✚", "☀", "♥")
_SUDOKU_BASE = [1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1]


def _simon(difficulty: str, param: Any = None) -> dict:
    length = (
        _SIMON_LENGTHS.get(difficulty, 5)
        if param is None else _resolve_param("simon", param, 5)
    )
    sequence = [_rng.randrange(4) for _ in range(length)]
    return {
        "challenge_type": "simon",
        "answer_type": "list",
        "question": "Watch the sequence, then tap it back.",
        "answer": json.dumps(sequence, separators=(",", ":")),
        "payload": {"grid": 2, "length": length, "sequence": sequence},
        "question_id": None,
    }


def _tileflip(difficulty: str, param: Any = None) -> dict:
    pairs = _resolve_param("tileflip", param, 8)
    cards = list(_TILE_SYMBOLS[:pairs]) * 2
    _rng.shuffle(cards)
    return {
        "challenge_type": "tileflip",
        "answer_type": "game",
        "question": f"Match all {pairs} pairs of cards.",
        "answer": str(pairs),
        "payload": {"size": 4, "cards": cards, "pairs": pairs},
        "question_id": None,
    }


def _stroop(difficulty: str, param: Any = None) -> dict:
    streak = (
        {"easy": 5, "normal": 6, "hard": 8}.get(difficulty, 6)
        if param is None else _resolve_param("stroop", param, 6)
    )
    colors = list(_STROOP_COLORS)
    trials = []
    for index in range(streak):
        word = _rng.choice(colors)
        ink = _rng.choice([key for key in colors if key != word])
        distractors = _rng.sample(
            [key for key in colors if key != ink], 3
        )
        options = [ink] + distractors
        _rng.shuffle(options)
        trials.append({
            "id": f"t{index}",
            "word": word,
            "ink": ink,
            "options": options,
        })
    expected = {trial["id"]: trial["ink"] for trial in trials}
    return {
        "challenge_type": "stroop",
        "answer_type": "map",
        "question": "Tap the ink colour, not the word.",
        "answer": json.dumps(expected, separators=(",", ":"), sort_keys=True),
        "payload": {"streak": streak, "trials": trials},
        "question_id": None,
    }


def _schulte(difficulty: str, param: Any = None) -> dict:
    size = (
        (5 if difficulty == "hard" else 4)
        if param is None else _resolve_param("schulte", param, 4)
    )
    total = size * size
    numbers = list(range(1, total + 1))
    _rng.shuffle(numbers)
    order = sorted(range(total), key=lambda index: numbers[index])
    return {
        "challenge_type": "schulte",
        "answer_type": "list",
        "question": f"Tap the numbers in order from 1 to {total}.",
        "answer": json.dumps(order, separators=(",", ":")),
        "payload": {"size": size, "numbers": numbers},
        "question_id": None,
    }


def _toggle_light(board: list[int], size: int, cell: int) -> None:
    row, col = divmod(cell, size)
    for dr, dc in ((0, 0), (-1, 0), (1, 0), (0, -1), (0, 1)):
        r, c = row + dr, col + dc
        if 0 <= r < size and 0 <= c < size:
            index = r * size + c
            board[index] = 1 - board[index]


def _lightsout(difficulty: str) -> dict:
    size = 3 if difficulty == "easy" else 4
    total = size * size
    board = [0] * total
    lit = _rng.sample(range(total), _rng.randint(5, 8))
    for cell in lit:
        board[cell] = 1
    return {
        "challenge_type": "lightsout",
        "answer_type": "list",
        "question": "Tap each lit light to turn it off.",
        "answer": json.dumps(
            {"size": size, "board": board, "solution": lit},
            separators=(",", ":"),
        ),
        "payload": {"size": size, "board": board},
        "question_id": None,
    }


def _minisudoku(difficulty: str) -> dict:
    digits = [1, 2, 3, 4]
    _rng.shuffle(digits)
    mapping = {i + 1: digits[i] for i in range(4)}
    solution = [mapping[value] for value in _SUDOKU_BASE]
    # Swapping the two rows inside a band and the two columns inside a stack
    # keeps every row, column and 2×2 box valid while varying the puzzle.
    def swap_rows(a: int, b: int) -> None:
        for col in range(4):
            solution[a * 4 + col], solution[b * 4 + col] = (
                solution[b * 4 + col], solution[a * 4 + col]
            )

    def swap_cols(a: int, b: int) -> None:
        for row in range(4):
            solution[row * 4 + a], solution[row * 4 + b] = (
                solution[row * 4 + b], solution[row * 4 + a]
            )

    if _rng.random() < 0.5:
        swap_rows(0, 1)
    if _rng.random() < 0.5:
        swap_rows(2, 3)
    if _rng.random() < 0.5:
        swap_cols(0, 1)
    if _rng.random() < 0.5:
        swap_cols(2, 3)
    blanks = {"easy": 4, "normal": 5, "hard": 6}.get(difficulty, 5)
    hidden = set(_rng.sample(range(16), blanks))
    puzzle = [0 if index in hidden else value
              for index, value in enumerate(solution)]
    return {
        "challenge_type": "minisudoku",
        "answer_type": "list",
        "question": (
            "Fill the 4×4 grid so every row, column and 2×2 box has 1–4."
        ),
        "answer": json.dumps(solution, separators=(",", ":")),
        "payload": {"size": 4, "puzzle": puzzle, "blanks": blanks},
        "question_id": None,
    }


def _slidepuzzle(difficulty: str) -> dict:
    size = 3
    solved = [1, 2, 3, 4, 5, 6, 7, 8, 0]
    board = list(solved)
    blank = 8
    previous = None
    moves = _rng.randint(10, 15)
    for _ in range(moves):
        row, col = divmod(blank, size)
        neighbors = []
        for dr, dc in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            r, c = row + dr, col + dc
            if 0 <= r < size and 0 <= c < size:
                index = r * size + c
                if index != previous:
                    neighbors.append(index)
        if not neighbors:
            neighbors = [index for index in range(size * size) if index != blank]
        target = _rng.choice(neighbors)
        board[blank], board[target] = board[target], board[blank]
        previous, blank = blank, target
    if board == solved:
        row, col = divmod(blank, size)
        neighbors = []
        for dr, dc in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            r, c = row + dr, col + dc
            if 0 <= r < size and 0 <= c < size:
                neighbors.append(r * size + c)
        target = _rng.choice(neighbors)
        board[blank], board[target] = board[target], board[blank]
    return {
        "challenge_type": "slidepuzzle",
        "answer_type": "list",
        "question": "Slide the tiles back into order, 1 to 8.",
        "answer": json.dumps(solved, separators=(",", ":")),
        "payload": {"size": size, "board": board, "moves": moves},
        "question_id": None,
    }


def _sortbars(difficulty: str) -> dict:
    count = 5 if difficulty == "easy" else 6
    mode = _rng.choice(("height", "shade"))
    values = [
        round(20 + index * (75 / (count - 1))) for index in range(count)
    ]
    items = list(values)
    _rng.shuffle(items)
    question = (
        "Sort the bars from shortest to tallest."
        if mode == "height"
        else "Sort the shades from darkest to lightest."
    )
    return {
        "challenge_type": "sortbars",
        "answer_type": "list",
        "question": question,
        "answer": json.dumps(values, separators=(",", ":")),
        "payload": {
            "mode": mode, "direction": "asc", "count": count, "items": items,
        },
        "question_id": None,
    }


def _rhythm(difficulty: str) -> dict:
    count = 6 if difficulty == "hard" else 4
    beats = []
    current = 600
    for index in range(count):
        if index:
            current += _rng.randint(320, 620)
        beats.append(current)
    window_ms = 240
    return {
        "challenge_type": "rhythm",
        "answer_type": "list",
        "question": "Watch the beat, then tap along with the flashes.",
        "answer": json.dumps(
            {"beats": beats, "window_ms": window_ms}, separators=(",", ":")
        ),
        "payload": {"beats": beats, "window_ms": window_ms},
        "question_id": None,
    }


def _sliders(difficulty: str) -> dict:
    target = [_rng.randint(20, 235) for _ in range(3)]
    # At least 15% of the 0-255 range (39/255 ≈ 15.3%) so near matches pass.
    tolerance = {"easy": 48, "normal": 39, "hard": 39}.get(difficulty, 39)
    return {
        "challenge_type": "sliders",
        "answer_type": "list",
        "question": "Mix the sliders to match the target colour.",
        "answer": json.dumps(
            {"target": target, "tolerance": tolerance}, separators=(",", ":")
        ),
        "payload": {
            "target": {"r": target[0], "g": target[1], "b": target[2]},
            "tolerance": tolerance,
            "max": 255,
        },
        "question_id": None,
    }


def generate_challenge(
    kind: str,
    difficulty: str = "normal",
    pool: list[dict] | None = None,
    exclude_question_id: int | None = None,
    pattern_size: int = 3,
    param: Any = None,
) -> dict:
    """Create one question/answer spec.  Falls back to maths if a pool is empty."""
    pool = pool or []
    if kind in CUSTOM_TYPES:
        candidates = [
            q for q in pool
            if (q.get("kind") or "text") == kind
            and int(q["id"]) != exclude_question_id
        ]
        if not candidates:
            candidates = [
                q for q in pool if (q.get("kind") or "text") == kind
            ]
        if candidates:
            spec = question_to_spec(_rng.choice(candidates))
            if kind == "choice" and param is not None:
                count = _resolve_param("choice", param, 1)
                if count > 1:
                    payload = dict(spec.get("payload") or {})
                    payload.update({
                        "choice_total": count,
                        "choice_index": 1,
                        "choice_remaining": count - 1,
                    })
                    spec["payload"] = payload
            return spec
    if kind == "color":
        return _color(difficulty)
    if kind == "pattern":
        return _pattern(
            difficulty,
            _resolve_param("pattern", pattern_size if param is None else param, 3),
        )
    if kind == "hold":
        return _hold()
    if kind == "typing":
        return _typing()
    if kind == "dice":
        return _dice()
    if kind == "game2048":
        return _game2048(param)
    if kind == "snake":
        return _snake(param)
    if kind == "whac":
        return _whac(param)
    if kind == "dino":
        return _dino(param)
    if kind == "simon":
        return _simon(difficulty, param)
    if kind == "tileflip":
        return _tileflip(difficulty, param)
    if kind == "stroop":
        return _stroop(difficulty, param)
    if kind == "schulte":
        return _schulte(difficulty, param)
    if kind == "lightsout":
        return _lightsout(difficulty)
    if kind == "minisudoku":
        return _minisudoku(difficulty)
    if kind == "slidepuzzle":
        return _slidepuzzle(difficulty)
    if kind == "breakout":
        target = _resolve_param("breakout", param, 16)
        return _simple_game(
            "breakout", target, f"Break all {target} bricks with the paddle."
        )
    if kind == "flappy":
        target = _resolve_param("flappy", param, 10)
        return _simple_game("flappy", target, f"Fly through {target} gaps.")
    if kind == "sortbars":
        return _sortbars(difficulty)
    if kind == "rhythm":
        return _rhythm(difficulty)
    if kind == "sliders":
        return _sliders(difficulty)
    return _math(difficulty)


def spec_payload(spec: dict) -> str | None:
    payload = spec.get("payload") or {}
    return json.dumps(payload, separators=(",", ":")) if payload else None


def payload_object(raw: str | None) -> dict:
    if not raw:
        return {}
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def check_answer(challenge_type: str, expected: str, raw: Any) -> bool:
    kind = challenge_type or "math"
    if kind == "math":
        return answers_match(raw, expected, "number")
    if kind == "text":
        return answers_match(raw, expected, "text")
    if kind == "choice":
        got = normalize_text_answer(raw)
        want = normalize_text_answer(expected)
        return got is not None and got == want
    if kind == "color":
        return isinstance(raw, str) and raw.strip().lower() == expected.strip().lower()
    if kind == "hold":
        return isinstance(raw, str) and raw.strip().lower() == "held"
    if kind == "typing":
        return isinstance(raw, str) and raw.strip() == expected.strip()
    if kind == "dice":
        try:
            return int(raw) == int(expected)
        except (TypeError, ValueError):
            return False
    if kind in (
        "game2048", "snake", "whac", "dino", "tileflip", "breakout", "flappy",
    ):
        return str(raw).strip() == str(expected).strip()
    if kind == "simon":
        if not isinstance(raw, list):
            return False
        if any(isinstance(x, bool) or not isinstance(x, int) for x in raw):
            return False
        try:
            want = [int(x) for x in json.loads(expected)]
        except (TypeError, ValueError):
            return False
        return raw == want
    if kind == "stroop":
        if not isinstance(raw, dict):
            return False
        try:
            want = json.loads(expected)
        except (TypeError, ValueError):
            return False
        if not isinstance(want, dict) or set(raw) != set(want):
            return False
        return all(
            isinstance(raw[key], str)
            and raw[key].strip().lower() == str(want[key]).strip().lower()
            for key in want
        )
    if kind == "schulte":
        if not isinstance(raw, list) or not raw:
            return False
        if any(isinstance(x, bool) or not isinstance(x, int) for x in raw):
            return False
        try:
            want = [int(x) for x in json.loads(expected)]
        except (TypeError, ValueError):
            return False
        return raw == want
    if kind == "lightsout":
        if not isinstance(raw, list) or not raw:
            return False
        try:
            data = json.loads(expected)
            size = int(data["size"])
            board = [int(x) for x in data["board"]]
        except (TypeError, ValueError, KeyError):
            return False
        if len(board) != size * size:
            return False
        for move in raw:
            if isinstance(move, bool) or not isinstance(move, int):
                return False
            if not (0 <= move < size * size):
                return False
            board[move] = 0
        return not any(board)
    if kind in ("minisudoku", "slidepuzzle"):
        if not isinstance(raw, list):
            return False
        if any(isinstance(x, bool) or not isinstance(x, int) for x in raw):
            return False
        try:
            want = [int(x) for x in json.loads(expected)]
        except (TypeError, ValueError):
            return False
        return raw == want
    if kind == "sortbars":
        if not isinstance(raw, list):
            return False
        try:
            got = [int(x) for x in raw if not isinstance(x, bool)]
            want = [int(x) for x in json.loads(expected)]
        except (TypeError, ValueError):
            return False
        return len(got) == len(raw) and got == want
    if kind == "rhythm":
        if not isinstance(raw, list) or not raw:
            return False
        try:
            data = json.loads(expected)
            beats = [float(x) for x in data["beats"]]
            window = float(data["window_ms"])
        except (TypeError, ValueError, KeyError):
            return False
        if len(raw) != len(beats):
            return False
        for value, beat in zip(raw, beats):
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                return False
            if abs(float(value) - beat) > window:
                return False
        return True
    if kind == "sliders":
        if not isinstance(raw, list) or len(raw) != 3:
            return False
        try:
            data = json.loads(expected)
            target = [int(x) for x in data["target"]]
            tolerance = int(data["tolerance"])
        except (TypeError, ValueError, KeyError):
            return False
        for value, want in zip(raw, target):
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                return False
            if not (0 <= float(value) <= 255):
                return False
            if abs(float(value) - want) > tolerance:
                return False
        return True
    if kind == "pattern":
        if not isinstance(raw, list):
            return False
        try:
            got = sorted({int(x) for x in raw if not isinstance(x, bool)})
            want = sorted({int(x) for x in json.loads(expected)})
        except (TypeError, ValueError):
            return False
        return bool(got) and got == want
    return False


def valid_choice_options(options: list[str]) -> str | None:
    if not (2 <= len(options) <= 6):
        return "Multiple choice needs 2-6 options"
    if len({o.casefold() for o in options}) != len(options):
        return "Multiple-choice options must be unique"
    if any(len(o) > 80 for o in options):
        return "Each option must be 80 characters or fewer"
    return None


def parse_choice_options(raw: Any) -> tuple[list[str], str | None]:
    if isinstance(raw, list):
        options = [str(x).strip() for x in raw]
    elif isinstance(raw, str):
        options = [line.strip() for line in raw.splitlines()]
    else:
        options = []
    options = [o for o in options if o]
    error = valid_choice_options(options)
    return options, error
