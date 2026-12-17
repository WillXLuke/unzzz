"""Localisation assets and default data locations."""

from __future__ import annotations

import os
import shutil
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from unzzz import __main__ as cli

ASSETS = Path(__file__).resolve().parents[1] / "unzzz" / "assets"


class I18nAssetTests(unittest.TestCase):
    def test_i18n_asset_has_all_languages(self) -> None:
        text = (ASSETS / "i18n.js").read_text()
        for marker in ('"zh"', '"ja"', '"fr"', '"de"', "unzzz.lang", "data-lang-select"):
            self.assertIn(marker, text)
        html = (ASSETS / "index.html").read_text()
        for native in ("中文", "日本語", "Français", "Deutsch"):
            self.assertIn(native, html)

    def test_every_page_loads_i18n(self) -> None:
        for name in ("index.html", "challenge.html", "alarm.html"):
            text = (ASSETS / name).read_text()
            self.assertIn('/i18n.js', text)
            self.assertLess(text.index('/i18n.js'), text.index('/app.js' if name == "index.html" else '/challenge.js' if name == "challenge.html" else '/alarm.js'))


class DefaultsTests(unittest.TestCase):
    def test_default_bind_and_port(self) -> None:
        env = {k: v for k, v in os.environ.items() if k not in {"UNZZZ_PORT", "UNZZZ_BIND"}}
        with mock.patch.dict(os.environ, env, clear=True):
            args = cli.build_parser().parse_args(["serve"])
            self.assertEqual(args.bind, "0.0.0.0")
            self.assertEqual(args.port, 8888)


class DataDirTests(unittest.TestCase):
    def test_env_override(self) -> None:
        with mock.patch.dict(os.environ, {"UNZZZ_DATA_DIR": "/srv/custom"}, clear=False):
            with mock.patch.object(cli.os, "geteuid", return_value=0):
                self.assertEqual(cli.default_data_dir(), Path("/srv/custom"))

    def test_system_root(self) -> None:
        env = {k: v for k, v in os.environ.items() if k != "UNZZZ_DATA_DIR"}
        with mock.patch.dict(os.environ, env, clear=True):
            with mock.patch.object(cli.os, "geteuid", return_value=0):
                self.assertEqual(cli.default_data_dir(), Path("/var/lib/unzzz"))

    def test_private_mode_for_created_directory(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "nested" / "unzzz"
            cli.ensure_data_dir(target)
            self.assertTrue(target.is_dir())
            self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o750)

    def test_xdg_user(self) -> None:
        env = {
            k: v for k, v in os.environ.items()
            if k not in {"UNZZZ_DATA_DIR", "XDG_DATA_HOME"}
        }
        env["HOME"] = "/home/alice"
        env["XDG_DATA_HOME"] = "/home/alice/.local/share"
        with mock.patch.dict(os.environ, env, clear=True):
            with mock.patch.object(cli.os, "geteuid", return_value=1000):
                self.assertEqual(
                    cli.default_data_dir(),
                    Path("/home/alice/.local/share/unzzz"),
                )


if __name__ == "__main__":
    unittest.main()


class NewUIAssetTests(unittest.TestCase):
    def test_english_card_templates_present(self) -> None:
        text = (ASSETS / "i18n.js").read_text()
        for key in ("card.each", "card.count", "card.all", "card.music"):
            self.assertIn(f'"{key}"', text)
        self.assertIn('"card.each": " · {n} each"', text)

    def test_ordered_plan_and_new_challenge_controls(self) -> None:
        html = (ASSETS / "index.html").read_text()
        for marker in (
            "challenge-plan-list", "alarm-muted", "Pattern paint",
            "Button hold", "Typing test", "Roll dice", "challenge-plan-add",
            "single-param-host", "alarm-music-random", "alarm-music-pool",
            "finish-sound-form", "question-sets-list",
        ):
            self.assertIn(marker, html)
        challenge = (ASSETS / "challenge.html").read_text()
        self.assertIn('id="back-link"', challenge)
        js = (ASSETS / "challenge.js").read_text()
        for marker in ("bindHold", "bindDice", "typing-phrase", "requestSubmit"):
            self.assertIn(marker, js)
        self.assertNotIn('style="grid-template-columns', js)
        self.assertIn("paint-size-${size}", js)
        css = (ASSETS / "style.css").read_text()
        self.assertIn(".paint-grid.paint-size-6", css)
        self.assertIn(".paint-grid.paint-size-9", css)
        self.assertIn("dice-number", js)
        self.assertNotIn("⚀", js)
        self.assertIn("setPointerCapture", js)
        self.assertIn("touch-action: none", css)
        self.assertIn("hold-active", js)
        self.assertIn("game2048-board", js)
        self.assertIn("const cells = 16", js)
        self.assertIn("gameInterval(step, 220)", js)
        self.assertIn("game.dino.vy = -8.4", js)
        self.assertNotIn("data-snake-dir", js)
        self.assertNotIn("dino-jump", js)
        self.assertIn("obstacle.hit", js)
        self.assertIn("game.obstacles", js)
        self.assertIn("game.pipes", js)
        self.assertIn("jumpHeld", js)
        self.assertIn("releaseJump", js)
        self.assertIn("drawDino", js)
        self.assertIn("tileflip-card.selected", css)
        self.assertIn(".question.long", css)
        self.assertNotIn('style="', js)
        for marker in (
            "Start game", "Restart", "snake-overlay", "breakout-overlay",
            "flappy-overlay", "sortbar-rank-", "Crashed — tap Restart.",
        ):
            self.assertIn(marker, js)
        alarm_js = (ASSETS / "alarm.js").read_text()
        self.assertIn("bindHoldStop", alarm_js)
        self.assertIn("hold-stop", alarm_js)
        self.assertIn("Hold to stop alarm", alarm_js)
        self.assertIn("hold-stop", css)
        app = (ASSETS / "app.js").read_text()
        self.assertIn("Open the alarm link and hold the stop button", app)
        self.assertNotIn("piano-grid", js)
        self.assertIn("margin-inline: auto", css)
        i18n = (ASSETS / "i18n.js").read_text()
        self.assertIn("Tap the screen to jump.", i18n)
        for key in (
            "Swipe the board", "Snake", "Whac-A-Mole", "Dino run",
            "Backup & restore", "Try a challenge", "Tap the screen to jump.",
        ):
            self.assertIn(key, i18n)
        self.assertIn("question-option-list", html)
        self.assertIn("question-option-add", html)
        self.assertIn("setting-audio-backend", html)
        app = (ASSETS / "app.js").read_text()
        self.assertIn("selectedAudioBackend", app)
        self.assertIn("filterAudioDevices", app)
        self.assertIn("audio_backend", app)
        i18n = (ASSETS / "i18n.js").read_text()
        self.assertIn("Reach the 128 tile in 2048", i18n)


class MinigameAssetTests(unittest.TestCase):
    def test_new_challenge_types_present_in_panel(self) -> None:
        html = (ASSETS / "index.html").read_text()
        app = (ASSETS / "app.js").read_text()
        i18n = (ASSETS / "i18n.js").read_text()
        labels = (
            "Simon Says", "Tile flip", "Stroop test", "Schulte grid",
            "Lights Out", "Mini Sudoku", "Sliding puzzle", "Brick breaker",
            "Flappy tap", "Sort bars", "Rhythm tap", "Slider mix",
        )
        for label in labels:
            self.assertIn(label, html, label)
            self.assertIn(label, app, label)
            self.assertIn(f'"{label}"', i18n, label)
        for key in (
            "Watch the sequence, then tap it back.",
            "Tap the ink colour, not the word.",
            "Turn all the lights off.",
            "Tap each lit light to turn it off.",
            "Slide the tiles back into order, 1 to 8.",
            "Sort the shades from darkest to lightest.",
            "Mix the sliders to match the target colour.",
            "Start game",
            "Restart",
            "Crashed — tap Restart.",
        ):
            self.assertIn(f'"{key}"', i18n, key)

    def test_minigame_client_controls_and_mobile_styles(self) -> None:
        js = (ASSETS / "challenge.js").read_text()
        css = (ASSETS / "style.css").read_text()
        for marker in (
            "bindSimon", "bindTileflip", "bindStroop", "bindSchulte",
            "bindLightsout", "bindMinisudoku", "bindSlidepuzzle",
            "bindBreakout", "bindFlappy", "bindSortbars", "bindRhythm",
            "bindSliders", "gameTimeout", "STRUCTURED_TYPES",
            "pointerdown", "pointermove", "setPointerCapture",
            "simon-grid", "tileflip-grid", "stroop-word", "schulte-grid",
            "lights-grid", "sudoku-grid", "slide-grid", "breakout-canvas",
            "flappy-canvas", "sortbars", "rhythm-pad", "slider-r",
        ):
            self.assertIn(marker, js, marker)
        for selector in (
            ".simon-grid", ".tileflip-grid", ".stroop-options", ".schulte-grid",
            ".lights-grid", ".sudoku-grid", ".slide-grid", ".breakout-canvas",
            ".flappy-canvas", ".sortbars", ".rhythm-pad", ".slider-row",
            ".game-frame", ".game-overlay", ".sortbar.mode-height.sortbar-rank-5",
        ):
            self.assertIn(selector, css, selector)
        self.assertIn("touch-action: manipulation", css)
        self.assertIn("touch-action: none", css)

    @unittest.skipUnless(shutil.which("node"), "node is not installed")
    def test_frontend_scripts_parse(self) -> None:
        node = shutil.which("node")
        for name in ("challenge.js", "app.js", "i18n.js", "alarm.js"):
            result = subprocess.run(
                [node, "--check", str(ASSETS / name)],
                capture_output=True, text=True, timeout=20,
            )
            self.assertEqual(result.returncode, 0, f"{name}: {result.stderr}")


class ThemeAndPreviewAssetTests(unittest.TestCase):
    def test_theme_and_preview_assets(self) -> None:
        html = (ASSETS / "index.html").read_text()
        app = (ASSETS / "app.js").read_text()
        css = (ASSETS / "style.css").read_text()
        challenge = (ASSETS / "challenge.js").read_text()
        alarm = (ASSETS / "alarm.js").read_text()
        for marker in ("setting-theme", "theme-form", "finish-beep-test"):
            self.assertIn(marker, html, marker)
        self.assertIn("applyTheme", app)
        self.assertIn("ui_theme", app)
        self.assertIn("testFinishBeep", app)
        self.assertNotIn("Pattern paint 6×6", app)
        self.assertNotIn("Pattern paint 9×9", app)
        self.assertNotIn("pattern6", app)
        self.assertNotIn("pattern9", app)
        for theme in ("green", "red", "yellow", "blue", "violet"):
            self.assertIn(f'html[data-theme="{theme}"]', css)
        self.assertIn("--accent-rgb", css)
        self.assertIn(".plan-step .plan-param", css)
        self.assertIn("dataset.theme", challenge)
        self.assertIn("dataset.theme", alarm)


class PerformanceAndVersionTests(unittest.TestCase):
    def test_challenge_selector_position_and_smooth_games(self) -> None:
        html = (ASSETS / "index.html").read_text()
        self.assertLess(
            html.index('id="alarm-challenge-order"'),
            html.index('id="single-challenge-type-field"'),
        )
        self.assertLess(
            html.index('id="single-challenge-type-field"'),
            html.index('id="challenge-plan-wrap"'),
        )
        js = (ASSETS / "challenge.js").read_text()
        for marker in (
            "requestAnimationFrame", "S.gameFrames", "cancelAnimationFrame",
            "const tilt =", "shadowScale", "drawDino",
        ):
            self.assertIn(marker, js)
        from unzzz import __version__
        self.assertEqual(__version__, "2.6.6")
        self.assertIn('id="auth-version">2.6.6', html)


class ChoiceReviewAndSettingsLayoutTests(unittest.TestCase):
    def test_choice_variants_and_layout_fixes(self) -> None:
        html = (ASSETS / "index.html").read_text()
        app = (ASSETS / "app.js").read_text()
        css = (ASSETS / "style.css").read_text()
        js = (ASSETS / "challenge.js").read_text()
        self.assertNotIn('value="random_choice"', html)
        self.assertNotIn('["random_choice",', app)
        for marker in (
            "correct-answer", "wrong-answer", "revealUntil",
            "Next question in 3 seconds", "setTimeout",
        ):
            self.assertIn(marker, js)
        self.assertIn("columns: 2", css)
        self.assertIn("break-inside: avoid", css)
        self.assertIn(".choice-option.correct-answer", css)
        self.assertIn("grid-template-rows: repeat(4, minmax(0, 1fr))", css)
        self.assertIn("Next question in 3 seconds", js)
        self.assertIn(".plan-step[data-plan-index]", app)
        self.assertIn("order-grid", html)
        self.assertIn("grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr)", css)
        self.assertIn("Accepted — the exact answer is", js)
        self.assertIn("Challenge reminder", js)
        i18n = (ASSETS / "i18n.js").read_text()
        for key in (
            "Import multiple choice as a question set",
            "Imported CSV collections are managed here",
            "Choose a colour theme for the panel",
            "Rename",
            "{n} questions · {type}",
        ):
            self.assertIn(key, i18n, key)


class Release265RegressionTests(unittest.TestCase):
    def test_notice_timer_copy_and_random_count_ui(self) -> None:
        html = (ASSETS / "index.html").read_text()
        app = (ASSETS / "app.js").read_text()
        js = (ASSETS / "challenge.js").read_text()
        i18n = (ASSETS / "i18n.js").read_text()
        web = (ASSETS.parent / "web.py").read_text()
        self.assertIn('id="challenge-count-field"', html)
        self.assertIn('$("#challenge-count-field")', app)
        self.assertIn("countField.hidden = randomOrder", app)
        self.assertIn('data-action="duplicate"', app)
        self.assertIn('/duplicate', app)
        self.assertIn('def alarm_duplicate', web)
        self.assertIn('"Alarm copied"', i18n)
        self.assertIn('"Copy alarm"', i18n)
        self.assertIn("noticeDeadline", js)
        self.assertNotIn(
            "if (S.noticeTimer) {\n      clearTimeout(S.noticeTimer);\n      S.noticeTimer = null;\n    }\n\n    if (data.state",
            js,
        )
        self.assertIn("body.intermediate", js)
        self.assertIn("epoch !== S.epoch", js)


class Release266RegressionTests(unittest.TestCase):
    def test_alarm_actions_reroll_and_slider_fixes(self) -> None:
        html = (ASSETS / "index.html").read_text()
        challenge_html = (ASSETS / "challenge.html").read_text()
        css = (ASSETS / "style.css").read_text()
        js = (ASSETS / "challenge.js").read_text()
        i18n = (ASSETS / "i18n.js").read_text()
        types = (ASSETS.parent / "challenge_types.py").read_text()
        self.assertIn("flex-wrap: nowrap", css)
        self.assertIn(".alarm-actions .btn.tiny", css)
        self.assertIn('id="reroll-btn"', challenge_html)
        self.assertIn('id="reroll-dialog"', challenge_html)
        self.assertIn("challenge progress will stay the same", challenge_html)
        self.assertIn("confirmReroll", js)
        self.assertIn("reroll_available", js)
        self.assertIn("/reroll", js)
        for key in (
            "New challenge", "Get new challenge", "Use your one re-roll?",
            "重新获取挑战",
        ):
            self.assertIn(key, i18n)
        self.assertIn("tolerance = {\"easy\": 48, \"normal\": 39, \"hard\": 39}", types)


class AddAllAndDocsTests(unittest.TestCase):
    def test_add_all_challenges_button_and_docs(self) -> None:
        root = ASSETS.parents[1]
        html = (ASSETS / "index.html").read_text()
        app = (ASSETS / "app.js").read_text()
        i18n = (ASSETS / "i18n.js").read_text()
        self.assertIn('id="challenge-plan-add-all"', html)
        self.assertIn("+ Add all available challenges", html)
        self.assertIn("challenge-plan-add-all", app)
        self.assertIn("All available challenges are already in the pool", app)
        self.assertIn("+ Add all available challenges", i18n)
        readme = (root / "README.md").read_text()
        self.assertIn("[中文](README_zh.md)", readme.splitlines()[2])
        zh = (root / "README_zh.md").read_text()
        self.assertIn("[English](README.md)", zh)
        for image in (
            "docs/minigame-dino.png", "docs/minigame-flappy.png",
            "docs/minigame-2048.png", "docs/minigame-simon.png",
            "docs/minigame-sudoku.png", "docs/minigame-sliders.png",
            "docs/theme-green.png", "docs/theme-red.png",
            "docs/theme-yellow.png", "docs/theme-blue.png",
            "docs/theme-violet.png",
        ):
            self.assertIn(image, readme)
            self.assertTrue((root / image).is_file(), image)
            self.assertTrue((root / image).stat().st_size > 10000)
        self.assertIn("GPL-2.0", readme)
        self.assertIn("GNU GENERAL PUBLIC LICENSE", (root / "LICENSE").read_text())
