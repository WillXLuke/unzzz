"""Alarm scheduling math and challenge questions.

All instants are epoch seconds (UTC).  Wall-clock arithmetic happens in the
configured IANA timezone so DST transitions behave correctly.
"""

from __future__ import annotations

import json
import re
import secrets
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{2,39}$")

DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
MODES = ("standard", "challenge")
DIFFICULTIES = ("easy", "normal", "hard")
QUESTION_SOURCES = ("auto", "custom")
CHALLENGE_TYPES = (
    "math", "text", "choice", "random_choice", "color", "pattern",
    "hold", "typing", "dice", "game2048",
    "snake", "whac", "dino",
    "simon", "tileflip", "stroop", "schulte", "lightsout",
    "minisudoku", "slidepuzzle", "breakout", "flappy", "sortbars",
    "rhythm", "sliders",
)
CUSTOM_TYPES = ("text", "choice", "random_choice")
PATTERN_SIZES = (3, 6, 9)
MAX_CHALLENGE_POOL = 30

# Adjustable per-challenge parameters.  ``field`` is the payload key for the
# parameter (useful in views/tests); the alarm plan stores pattern sizes in
# ``size`` (for backwards compatibility) and other parameters in ``param``.
CHALLENGE_PARAMS = {
    "pattern": {"field": "size", "default": 3, "options": (3, 6, 9)},
    "game2048": {"field": "target", "default": 128,
                 "options": (64, 128, 256, 512, 1024, 2048)},
    "snake": {"field": "target", "default": 10, "min": 5, "max": 50},
    "whac": {"field": "target", "default": 10, "min": 5, "max": 30},
    "dino": {"field": "target", "default": 15, "min": 5, "max": 30},
    "breakout": {"field": "target", "default": 16, "min": 4, "max": 16},
    "flappy": {"field": "target", "default": 10, "min": 5, "max": 20},
    "tileflip": {"field": "pairs", "default": 8, "min": 4, "max": 8},
    "simon": {"field": "length", "default": 5, "min": 3, "max": 8},
    "stroop": {"field": "streak", "default": 6, "min": 3, "max": 10},
    "schulte": {"field": "size", "default": 4, "min": 3, "max": 5},
}


def validate_challenge_param(
    kind: str, raw: object, fallback: object = None
) -> tuple[int | None, str | None]:
    cfg = CHALLENGE_PARAMS.get(kind)
    if not cfg:
        return None, None
    if raw is None or raw == "":
        raw = cfg["default"] if fallback is None else fallback
    if isinstance(raw, bool):
        return None, f"{kind} parameter must be a number"
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return None, f"{kind} parameter must be a number"
    if "options" in cfg:
        if value not in cfg["options"]:
            opts = ", ".join(str(v) for v in cfg["options"])
            return None, f"{kind} parameter must be one of: {opts}"
    else:
        if not (cfg["min"] <= value <= cfg["max"]):
            return None, (
                f"{kind} parameter must be between {cfg['min']} and {cfg['max']}"
            )
    return value, None
QUESTION_KINDS = ("text", "choice")
COMPLETION_MODES = ("all", "count")
MAX_ALARM_USERS = 6
STATES_LIVE = ("ringing", "snoozed")

# Root-level shortlinks share the namespace with the panel.
RESERVED_SLUGS = {
    "api", "s", "qr", "healthz", "app.js", "style.css", "challenge.js",
    "alarm.js", "favicon.svg", "media", "static", "login", "setup", "admin",
    "favicon.ico", "robots.txt",
}

_rng = secrets.SystemRandom()


def load_timezone(name: str | None) -> ZoneInfo:
    try:
        return ZoneInfo(name or "UTC")
    except (ZoneInfoNotFoundError, ValueError, TypeError):
        return ZoneInfo("UTC")


def detect_system_timezone() -> str:
    """Best-effort detection of the host timezone without third-party deps."""
    for path in ("/etc/timezone", "/var/db/Timezone"):
        try:
            raw = Path(path).read_text(encoding="utf-8").strip()
            if raw:
                try:
                    ZoneInfo(raw)
                    return raw
                except (ZoneInfoNotFoundError, ValueError):
                    pass
        except OSError:
            continue
    # /etc/localtime is usually a symlink into /usr/share/zoneinfo
    try:
        import os

        target = os.path.realpath("/etc/localtime")
        marker = "/zoneinfo/"
        if marker in target:
            candidate = target.split(marker, 1)[1]
            ZoneInfo(candidate)
            return candidate
    except OSError:
        pass
    return "UTC"


def now_local(tz: ZoneInfo, ts: float | None = None) -> datetime:
    return datetime.fromtimestamp(ts, tz) if ts is not None else datetime.now(tz)


def _day_is_active(day: date, days_mask: int) -> bool:
    return bool(days_mask & (1 << (day.isoweekday() - 1)))


def next_occurrence(
    *,
    hhmm: str,
    days_mask: int,
    once_date: str | None,
    tz: ZoneInfo,
    after_ts: float | None = None,
) -> float | None:
    """Next epoch instant strictly after *after_ts* (default: now)."""
    now_ts = now_local(tz).timestamp() if after_ts is None else after_ts
    now = now_local(tz, now_ts)
    hour, minute = (int(x) for x in hhmm.split(":"))

    if not days_mask:
        if not once_date:
            return None
        try:
            d = date.fromisoformat(once_date)
        except ValueError:
            return None
        candidate = datetime(d.year, d.month, d.day, hour, minute, tzinfo=tz)
        if candidate.timestamp() > now_ts:
            return candidate.timestamp()
        return None

    # A year of holidays is allowed, so scan generously.
    for offset in range(0, 400):
        day = now.date() + timedelta(days=offset)
        if not _day_is_active(day, days_mask):
            continue
        candidate = datetime(day.year, day.month, day.day, hour, minute, tzinfo=tz)
        if candidate.timestamp() > now_ts:
            return candidate.timestamp()
    return None


def days_to_mask(days: list[int] | None) -> int:
    mask = 0
    for d in days or []:
        if isinstance(d, bool) or not isinstance(d, int) or not (1 <= d <= 7):
            raise ValueError("days must be ISO weekdays 1-7 (Mon-Sun)")
        mask |= 1 << (d - 1)
    return mask


def mask_to_days(mask: int) -> list[int]:
    return [i + 1 for i in range(7) if mask & (1 << i)]


def format_days(mask: int, once_date: str | None) -> str:
    days = mask_to_days(mask)
    if not days:
        return f"Once on {once_date}" if once_date else "Never"
    if mask == 0b1111111:
        return "Every day"
    if mask == 0b0011111:
        return "Weekdays"
    if mask == 0b1100000:
        return "Weekends"
    return " ".join(DAY_NAMES[d - 1] for d in days)


def human_next(ts: float | None, tz: ZoneInfo, now_ts: float | None = None) -> str:
    if ts is None:
        return "not scheduled"
    now = now_local(tz, now_ts)
    target = now_local(tz, ts)
    delta = int(round((ts - now.timestamp()) / 60))
    if delta < 1:
        return "in less than a minute"
    if delta < 60:
        return f"in {delta} min"
    if delta < 60 * 24:
        h, m = divmod(delta, 60)
        return f"in {h}h {m}m" if m else f"in {h}h"
    days = (target.date() - now.date()).days
    if days == 1:
        return f"tomorrow at {target.strftime('%H:%M')}"
    if days < 7:
        return f"{DAY_NAMES[target.weekday()]} at {target.strftime('%H:%M')}"
    return target.strftime("%a %d %b at %H:%M")


def iso_local(ts: float | None, tz: ZoneInfo) -> str | None:
    if ts is None:
        return None
    return now_local(tz, ts).isoformat(timespec="seconds")


def random_slug() -> str:
    return "alarm-" + secrets.token_hex(4)


# ---------------------------------------------------------------- questions
def make_question(difficulty: str = "normal") -> tuple[str, str]:
    """Return (question_text, answer_string). Answers are never negative."""
    if difficulty not in DIFFICULTIES:
        difficulty = "normal"
    if difficulty == "easy":
        kind = _rng.choice(["add", "sub", "mul", "add"])
        if kind == "add":
            a, b = _rng.randint(6, 30), _rng.randint(6, 30)
            return f"{a} + {b}", str(a + b)
        if kind == "sub":
            a = _rng.randint(15, 45)
            b = _rng.randint(2, a - 1)
            return f"{a} − {b}", str(a - b)
        a, b = _rng.randint(2, 9), _rng.randint(2, 9)
        return f"{a} × {b}", str(a * b)

    if difficulty == "hard":
        kind = _rng.choice(["mul", "muladd", "mulsplit"])
        a, b = _rng.randint(6, 19), _rng.randint(6, 19)
        if kind == "mul":
            return f"{a} × {b}", str(a * b)
        c = _rng.randint(3, 25)
        if kind == "muladd":
            return f"{a} × {b} + {c}", str(a * b + c)
        c = _rng.randint(1, a * b - 1)
        return f"{a} × {b} − {c}", str(a * b - c)

    kind = _rng.choice(["mul", "add3", "sub", "mulsub"])
    if kind == "add3":
        a, b, c = _rng.randint(11, 49), _rng.randint(11, 49), _rng.randint(2, 19)
        return f"{a} + {b} + {c}", str(a + b + c)
    if kind == "sub":
        a, b = _rng.randint(30, 99), _rng.randint(10, 29)
        return f"{a} − {b}", str(a - b)
    a, b = _rng.randint(3, 12), _rng.randint(3, 12)
    if kind == "mulsub":
        c = _rng.randint(1, a * b - 1)
        return f"{a} × {b} − {c}", str(a * b - c)
    return f"{a} × {b}", str(a * b)


def parse_answer(raw: object) -> int | None:
    if isinstance(raw, bool):
        return None
    if isinstance(raw, int):
        return raw
    if isinstance(raw, str):
        text = raw.strip().replace(",", "")
        if re.fullmatch(r"-?\d{1,9}", text):
            return int(text)
    return None


def normalize_text_answer(raw: object) -> str | None:
    if isinstance(raw, bool) or not isinstance(raw, (str, int, float)):
        return None
    value = " ".join(str(raw).strip().split()).casefold()
    return value or None


def answers_match(raw: object, expected: str, answer_type: str = "number") -> bool:
    if answer_type == "text":
        got = normalize_text_answer(raw)
        want = normalize_text_answer(expected)
        return got is not None and got == want
    value = parse_answer(raw)
    return value is not None and str(value) == str(expected).strip()


# --------------------------------------------------------------- validation
def normalize_challenge_plan(
    raw: object,
    count: int,
    fallback_type: str,
    fallback_size: int = 3,
    random_order: bool = False,
) -> tuple[list[dict] | None, str | None]:
    """Normalize a fixed plan or random challenge pool.

    Fixed plans have exactly ``count`` entries.  Random plans are a pool of
    entries that may be longer than ``count``; engines sample from the pool.
    Parameters are stored as ``size`` for pattern paint and ``param`` for all
    other configurable challenge types.
    """
    count = max(1, min(10, int(count)))
    entries: list[object]
    if isinstance(raw, list) and raw:
        entries = list(raw)
    else:
        entries = [fallback_type] * count
    if random_order:
        if len(entries) > MAX_CHALLENGE_POOL:
            return None, (
                f"The challenge pool can hold at most {MAX_CHALLENGE_POOL} challenges"
            )
    elif len(entries) != count:
        return None, "The challenge plan must match Challenges per person"
    plan: list[dict] = []
    for entry in entries:
        is_dict = isinstance(entry, dict)
        raw_type = entry.get("type") if is_dict else entry
        raw_param = entry.get("param") if is_dict else None
        raw_size = entry.get("size") if is_dict else None
        if kind := (raw_type.strip().lower() if isinstance(raw_type, str) else None):
            pass
        else:
            return None, "Invalid challenge type in the plan"
        if kind in ("pattern3", "pattern6", "pattern9"):
            raw_param = int(kind[-1])
            kind = "pattern"
        elif kind == "pattern" and raw_param is None:
            raw_param = raw_size if raw_size is not None else fallback_size
        if kind not in CHALLENGE_TYPES:
            return None, f"Unknown challenge type: {raw_type}"
        cfg = CHALLENGE_PARAMS.get(kind)
        item: dict = {"type": kind}
        if cfg:
            fallback = fallback_size if kind == "pattern" else None
            value, err = validate_challenge_param(kind, raw_param, fallback)
            if err:
                return None, err
            if kind == "pattern":
                item["size"] = value
            else:
                item["param"] = value
        plan.append(item)
    return plan, None


def plan_types(plan: list[dict] | None) -> list[str]:
    return [str(item.get("type", "math")) for item in (plan or [])]


def validate_alarm_payload(
    data: dict,
    *,
    tz: ZoneInfo,
    users: list[dict] | None = None,
    question_count: int = 0,
    question_counts: dict[str, int] | None = None,
    auto_slug: str | None = None,
) -> tuple[dict | None, str | None]:
    """Validate a create/update alarm request. Returns (clean, error).

    ``users`` is the full user list; it is used for participant validation.
    """
    if not isinstance(data, dict):
        return None, "Invalid request body"
    users = users or []

    label = str(data.get("label", "Alarm")).strip()
    if not (1 <= len(label) <= 60):
        return None, "Label must be 1-60 characters"

    hhmm = str(data.get("time", "")).strip()
    if not TIME_RE.match(hhmm):
        return None, "Time must be HH:MM (24-hour)"

    raw_days = data.get("days") or []
    if not isinstance(raw_days, list):
        return None, "days must be a list of weekdays"
    try:
        mask = days_to_mask(raw_days)
    except ValueError as exc:
        return None, str(exc)

    once_date = data.get("once_date") or None
    if once_date is not None:
        once_date = str(once_date).strip()
        if not DATE_RE.match(once_date):
            return None, "once_date must be YYYY-MM-DD"
        try:
            date.fromisoformat(once_date)
        except ValueError:
            return None, "once_date is not a real date"
    if mask and once_date:
        return None, "Choose repeat days or a one-time date, not both"
    if not mask and not once_date:
        return None, "Choose repeat days or a one-time date"

    enabled = bool(data.get("enabled", True))
    mode = str(data.get("mode", "standard"))
    if mode not in MODES:
        return None, "mode must be standard or challenge"
    difficulty = str(data.get("difficulty", "normal"))
    if difficulty not in DIFFICULTIES:
        return None, "difficulty must be easy, normal or hard"

    def clamp_int(key: str, default: int, lo: int, hi: int) -> tuple[int, str | None]:
        try:
            value = int(data.get(key, default))
        except (TypeError, ValueError):
            return default, f"{key} must be a number"
        if not (lo <= value <= hi):
            return default, f"{key} must be between {lo} and {hi}"
        return value, None

    snooze_minutes, err = clamp_int("snooze_minutes", 9, 1, 30)
    if err:
        return None, err
    max_snoozes, err = clamp_int("max_snoozes", 2, 0, 5)
    if err:
        return None, err
    max_ring_minutes, err = clamp_int("max_ring_minutes", 15, 1, 120)
    if err:
        return None, err

    # ---------------------------------------------------------- participants
    user_by_id = {int(u["id"]): u for u in users}
    participants: list[int] = []
    if mode == "challenge":
        raw_participants = data.get("participants", None)
        if raw_participants is None:
            # Backwards-compatible default: the first six active users.
            participants = [
                int(u["id"]) for u in users if u.get("active")
            ][:MAX_ALARM_USERS]
        else:
            if not isinstance(raw_participants, list):
                return None, "participants must be a list of user ids"
            seen = set()
            for raw_id in raw_participants:
                if isinstance(raw_id, bool):
                    return None, "participants must be user ids"
                try:
                    uid = int(raw_id)
                except (TypeError, ValueError):
                    return None, "participants must be user ids"
                if uid not in user_by_id:
                    return None, "One of the selected users no longer exists"
                if uid in seen:
                    continue
                seen.add(uid)
                participants.append(uid)
            if len(participants) > MAX_ALARM_USERS:
                return None, f"An alarm can select at most {MAX_ALARM_USERS} users"
            if not participants:
                return None, "Select at least one active user for a challenge alarm"
        active_selected = [uid for uid in participants if user_by_id[uid].get("active")]
        if enabled and not active_selected:
            return None, "Select at least one active user for a challenge alarm"

    completion_mode = str(data.get("completion_mode", "all"))
    if completion_mode not in COMPLETION_MODES:
        return None, "completion_mode must be all or count"
    if mode != "challenge":
        completion_mode = "all"
    target_count = 1
    if mode == "challenge" and completion_mode == "count":
        raw_target = data.get("target_count", 1)
        try:
            target_count = int(raw_target)
        except (TypeError, ValueError):
            return None, "target_count must be a number"
        if not participants:
            return None, "Select participants before setting a target"
        if not (1 <= target_count <= len(participants)):
            return None, f"target_count must be between 1 and {len(participants)}"

    challenge_type = str(
        data.get("challenge_type")
        or ("text" if data.get("question_source") == "custom" else "math")
    )
    if challenge_type in ("pattern3", "pattern6", "pattern9"):
        challenge_type = "pattern"
        try:
            data["pattern_size"] = int(str(data.get("challenge_type"))[-1])
        except (TypeError, ValueError):
            pass
    if challenge_type not in CHALLENGE_TYPES:
        return None, "Unknown challenge type"
    if mode != "challenge":
        challenge_type = "math"
    try:
        challenge_count = int(data.get("challenge_count", 1))
    except (TypeError, ValueError):
        return None, "Challenges per person must be a whole number"
    if not (1 <= challenge_count <= 10):
        return None, "Challenges per person must be between 1 and 10"
    if mode != "challenge":
        challenge_count = 1
    pattern_size = int(data.get("pattern_size", 3) or 3)
    if pattern_size not in PATTERN_SIZES:
        return None, "Pattern size must be 3, 6 or 9"
    challenge_order = str(data.get("challenge_order") or "fixed").strip().lower()
    if challenge_order not in ("fixed", "random"):
        return None, "challenge_order must be fixed or random"
    try:
        random_min = int(data.get("challenge_random_min", challenge_count))
        random_max = int(data.get("challenge_random_max", challenge_count))
    except (TypeError, ValueError):
        return None, "Random challenge range must be whole numbers"
    plan = None
    if mode == "challenge":
        plan, plan_error = normalize_challenge_plan(
            data.get("challenge_plan"),
            challenge_count,
            challenge_type,
            pattern_size,
            random_order=(challenge_order == "random"),
        )
        if plan_error:
            return None, plan_error
        pool_limit = min(10, len(plan or []))
        if challenge_order == "random":
            if not (1 <= random_min <= random_max <= pool_limit):
                return None, (
                    "Random challenge range must be within 1 and the challenge pool"
                )
        else:
            random_min = random_max = challenge_count
        challenge_type = plan[0]["type"]
        pattern_size = plan[0].get("size", pattern_size)
    else:
        challenge_order = "fixed"
        random_min = random_max = 1
    question_source = (
        "custom" if any(t in CUSTOM_TYPES for t in plan_types(plan)) else "auto"
    )
    counts = dict(question_counts or {})
    if question_count:
        counts.setdefault("text", int(question_count))
    if enabled and mode == "challenge":
        for step_type in plan_types(plan):
            if step_type not in CUSTOM_TYPES:
                continue
            pool_kind = "choice" if step_type == "random_choice" else step_type
            if counts.get(pool_kind, 0) < 1:
                label = "text" if pool_kind == "text" else "multiple-choice"
                return None, f"Add at least one {label} question before using this type"

    # ----------------------------------------------------------------- music
    music_id = data.get("music_id")
    if music_id in (None, "", 0, "0"):
        music_id = None
    else:
        try:
            music_id = int(music_id)
        except (TypeError, ValueError):
            return None, "music_id must be a number"

    # ------------------------------------------------------------------ slug
    slug = None
    raw_slug = str(data.get("slug") or "").strip().lower()
    if raw_slug:
        if not SLUG_RE.match(raw_slug):
            return None, "Shortlink must be 3-40 chars: a-z, 0-9, - or _"
        if raw_slug in RESERVED_SLUGS:
            return None, "That shortlink is reserved"
        slug = raw_slug
    else:
        slug = (auto_slug or random_slug()).lower()
        if not SLUG_RE.match(slug):
            slug = random_slug()
        if slug in RESERVED_SLUGS:
            slug = random_slug()

    # --------------------------------------------------------------- next run
    next_fire = None
    if enabled:
        next_fire = next_occurrence(
            hhmm=hhmm,
            days_mask=mask,
            once_date=once_date if not mask else None,
            tz=tz,
        )
        if next_fire is None:
            if not mask:
                return None, "That one-time date/time is in the past"
            return None, "No future alarm day"

    clean = {
        "label": label,
        "time": hhmm,
        "days_mask": mask,
        "once_date": once_date if not mask else None,
        "enabled": enabled,
        "mode": mode,
        "difficulty": difficulty,
        "snooze_minutes": snooze_minutes,
        "max_snoozes": max_snoozes,
        "max_ring_minutes": max_ring_minutes,
        "participants": participants,
        "completion_mode": completion_mode,
        "target_count": target_count,
        "question_source": question_source,
        "challenge_type": challenge_type,
        "challenge_count": challenge_count,
        "challenge_plan": json.dumps(plan, separators=(",", ":")) if plan else None,
        "challenge_order": challenge_order,
        "challenge_random_min": random_min,
        "challenge_random_max": random_max,
        "pattern_size": pattern_size,
        "finish_beep": bool(data.get("finish_beep", False)),
        "muted": bool(data.get("muted", False)),
        "music_id": music_id,
        "music_random": bool(data.get("music_random", False)),
        "music_pool": data.get("music_pool"),
        "slug": slug,
        "next_fire": next_fire,
    }
    return clean, None
