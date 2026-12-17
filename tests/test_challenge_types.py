"""Typed challenge generation and answer checking."""

from __future__ import annotations

import json
import unittest

from unzzz.challenge_types import (
    check_answer,
    generate_challenge,
    parse_choice_options,
    question_to_spec,
    valid_choice_options,
)


class ChallengeTypeTests(unittest.TestCase):
    def test_math_generation_and_check(self) -> None:
        spec = generate_challenge("math", "normal")
        self.assertEqual(spec["challenge_type"], "math")
        self.assertEqual(spec["answer_type"], "number")
        expr = spec["question"].replace("×", "*").replace("−", "-")
        self.assertEqual(str(int(eval(expr, {"__builtins__": {}}, {}))), spec["answer"])
        self.assertTrue(check_answer("math", spec["answer"], spec["answer"]))
        self.assertFalse(check_answer("math", spec["answer"], "999999"))

    def test_text_pool_generation(self) -> None:
        pool = [
            {"id": 1, "question": "Cat?", "answer": "Mochi", "kind": "text", "options": None},
            {"id": 2, "question": "Floor?", "answer": "3", "kind": "text", "options": None},
        ]
        spec = generate_challenge("text", "normal", pool)
        self.assertEqual(spec["challenge_type"], "text")
        self.assertIn(spec["question"], ("Cat?", "Floor?"))
        self.assertTrue(check_answer("text", spec["answer"], spec["answer"].upper()))
        self.assertFalse(check_answer("text", spec["answer"], "wrong"))

    def test_choice_pool_payload_and_check(self) -> None:
        pool = [{
            "id": 7, "question": "Pick blue", "answer": "Blue", "kind": "choice",
            "options": json.dumps(["Red", "Blue", "Green", "Yellow"]),
        }]
        spec = generate_challenge("choice", "normal", pool)
        self.assertEqual(spec["challenge_type"], "choice")
        self.assertEqual(spec["payload"]["options"], ["Red", "Blue", "Green", "Yellow"])
        self.assertTrue(check_answer("choice", "Blue", " blue "))
        self.assertFalse(check_answer("choice", "Blue", "Green"))
        self.assertFalse(check_answer("choice", "Blue", ""))

    def test_color_generation_and_check(self) -> None:
        spec = generate_challenge("color", "normal")
        self.assertEqual(spec["challenge_type"], "color")
        payload = spec["payload"]
        keys = [c["key"] for c in payload["options"]]
        self.assertEqual(len(keys), 4)
        self.assertIn(payload["target"]["key"], keys)
        self.assertTrue(check_answer("color", spec["answer"], spec["answer"]))
        wrong = next(k for k in keys if k != spec["answer"])
        self.assertFalse(check_answer("color", spec["answer"], wrong))

    def test_pattern_generation_and_check(self) -> None:
        spec = generate_challenge("pattern", "normal")
        self.assertEqual(spec["challenge_type"], "pattern")
        payload = spec["payload"]
        self.assertEqual(payload["size"], 3)
        self.assertEqual(len(payload["target"]), 4)
        self.assertTrue(check_answer("pattern", spec["answer"], payload["target"]))
        self.assertTrue(check_answer("pattern", spec["answer"], list(reversed(payload["target"]))))
        self.assertFalse(check_answer("pattern", spec["answer"], payload["target"][:-1]))
        self.assertFalse(check_answer("pattern", spec["answer"], []))

    def test_choice_option_validation(self) -> None:
        self.assertIsNone(valid_choice_options(["A", "B"]))
        self.assertIn("2-6", valid_choice_options(["A"]))
        self.assertIn("unique", valid_choice_options(["A", "a"]))
        options, error = parse_choice_options("A\nB\n\nC")
        self.assertIsNone(error)
        self.assertEqual(options, ["A", "B", "C"])
        options, error = parse_choice_options("one")
        self.assertIsNotNone(error)

    def test_question_to_spec(self) -> None:
        spec = question_to_spec({
            "id": 3, "question": "Q", "answer": "A", "kind": "choice",
            "options": '["A","B"]', "created_at": 0,
        })
        self.assertEqual(spec["answer_type"], "choice")
        self.assertEqual(spec["payload"], {"options": ["A", "B"]})
        self.assertEqual(spec["question_id"], 3)


if __name__ == "__main__":
    unittest.main()


class NewChallengeTypeTests(unittest.TestCase):
    def test_pattern_sizes(self) -> None:
        for size, cells in ((3, 16), (6, 36), (9, 81)):
            spec = generate_challenge("pattern", "normal", pattern_size=size)
            self.assertEqual(spec["payload"]["size"], size)
            self.assertLessEqual(max(spec["payload"]["target"]), cells - 1)
            self.assertTrue(check_answer("pattern", spec["answer"], spec["payload"]["target"]))

    def test_hold(self) -> None:
        spec = generate_challenge("hold")
        self.assertEqual(spec["challenge_type"], "hold")
        self.assertEqual(spec["payload"]["seconds"], 5)
        self.assertTrue(check_answer("hold", spec["answer"], "held"))
        self.assertFalse(check_answer("hold", spec["answer"], "hold"))

    def test_typing_is_exact(self) -> None:
        spec = generate_challenge("typing")
        phrase = spec["payload"]["phrase"]
        self.assertLess(len(phrase.split()), 15)
        self.assertTrue(check_answer("typing", phrase, phrase))
        self.assertFalse(check_answer("typing", phrase, phrase.upper()))
        self.assertFalse(check_answer("typing", phrase, phrase + "!"))

    def test_dice(self) -> None:
        spec = generate_challenge("dice")
        target = spec["payload"]["target"]
        self.assertIn(target, range(1, 7))
        self.assertTrue(check_answer("dice", spec["answer"], str(target)))
        self.assertFalse(check_answer("dice", spec["answer"], str(target % 6 + 1)))


class Game2048Tests(unittest.TestCase):
    def test_generation_and_check(self) -> None:
        spec = generate_challenge("game2048")
        self.assertEqual(spec["challenge_type"], "game2048")
        self.assertEqual(spec["payload"]["target"], 128)
        self.assertTrue(check_answer("game2048", spec["answer"], "128"))
        self.assertFalse(check_answer("game2048", spec["answer"], "64"))


class GameChallengesTests(unittest.TestCase):
    def test_generated_games_and_targets(self) -> None:
        for kind, target in (
            ("snake", 10), ("whac", 10), ("dino", 15),
        ):
            spec = generate_challenge(kind)
            self.assertEqual(spec["challenge_type"], kind)
            self.assertEqual(spec["payload"]["target"], target)
            self.assertTrue(check_answer(kind, spec["answer"], str(target)))
            self.assertFalse(check_answer(kind, spec["answer"], "0"))


class MinigameChallengeTypeTests(unittest.TestCase):
    def test_simon_sequence_and_check(self) -> None:
        for difficulty, length in (("easy", 4), ("normal", 5), ("hard", 6)):
            spec = generate_challenge("simon", difficulty)
            payload = spec["payload"]
            sequence = payload["sequence"]
            self.assertEqual(spec["challenge_type"], "simon")
            self.assertEqual(payload["grid"], 2)
            self.assertEqual(payload["length"], length)
            self.assertEqual(len(sequence), length)
            self.assertTrue(all(0 <= value < 4 for value in sequence))
            self.assertTrue(check_answer("simon", spec["answer"], sequence))
            wrong = list(sequence)
            wrong[0] = (wrong[0] + 1) % 4
            self.assertFalse(check_answer("simon", spec["answer"], wrong))
            self.assertFalse(check_answer("simon", spec["answer"], sequence[:-1]))
            self.assertFalse(
                check_answer("simon", spec["answer"], [str(x) for x in sequence])
            )

    def test_tileflip_cards_and_check(self) -> None:
        spec = generate_challenge("tileflip")
        payload = spec["payload"]
        cards = payload["cards"]
        self.assertEqual(spec["challenge_type"], "tileflip")
        self.assertEqual(payload["size"], 4)
        self.assertEqual(payload["pairs"], 8)
        self.assertEqual(len(cards), 16)
        self.assertEqual(len(set(cards)), 8)
        for symbol in set(cards):
            self.assertEqual(cards.count(symbol), 2)
        self.assertTrue(check_answer("tileflip", spec["answer"], "8"))
        self.assertFalse(check_answer("tileflip", spec["answer"], "7"))

    def test_stroop_trials_and_map_check(self) -> None:
        spec = generate_challenge("stroop", "normal")
        payload = spec["payload"]
        trials = payload["trials"]
        self.assertEqual(payload["streak"], 6)
        self.assertEqual(len(trials), 6)
        expected = json.loads(spec["answer"])
        for trial in trials:
            self.assertNotEqual(trial["word"], trial["ink"])
            self.assertEqual(len(trial["options"]), 4)
            self.assertIn(trial["ink"], trial["options"])
            self.assertEqual(len(set(trial["options"])), 4)
            self.assertEqual(expected[trial["id"]], trial["ink"])
        self.assertTrue(check_answer("stroop", spec["answer"], expected))
        wrong = dict(expected)
        first = next(iter(wrong))
        wrong[first] = "brown" if wrong[first] != "brown" else "pink"
        self.assertFalse(check_answer("stroop", spec["answer"], wrong))
        missing = dict(expected)
        missing.pop(first)
        self.assertFalse(check_answer("stroop", spec["answer"], missing))
        extra = dict(expected, extra="red")
        self.assertFalse(check_answer("stroop", spec["answer"], extra))
        self.assertFalse(check_answer("stroop", spec["answer"], "red"))

    def test_schulte_grid_and_order(self) -> None:
        for difficulty, size in (("easy", 4), ("normal", 4), ("hard", 5)):
            spec = generate_challenge("schulte", difficulty)
            payload = spec["payload"]
            numbers = payload["numbers"]
            self.assertEqual(payload["size"], size)
            self.assertEqual(sorted(numbers), list(range(1, size * size + 1)))
            order = json.loads(spec["answer"])
            self.assertEqual([numbers[index] for index in order],
                             list(range(1, size * size + 1)))
            self.assertTrue(check_answer("schulte", spec["answer"], order))
            swapped = list(order)
            swapped[0], swapped[1] = swapped[1], swapped[0]
            self.assertFalse(check_answer("schulte", spec["answer"], swapped))
            self.assertFalse(check_answer("schulte", spec["answer"], order[:-1]))
            self.assertFalse(check_answer("schulte", spec["answer"], []))

    def test_lightsout_generated_board_is_solvable(self) -> None:
        for difficulty in ("easy", "normal", "hard"):
            for _ in range(8):
                spec = generate_challenge("lightsout", difficulty)
                payload = spec["payload"]
                size = payload["size"]
                board = payload["board"]
                self.assertEqual(size, 3 if difficulty == "easy" else 4)
                self.assertEqual(len(board), size * size)
                self.assertTrue(any(board))
                self.assertGreaterEqual(sum(board), 5)
                self.assertLessEqual(sum(board), 8)
                data = json.loads(spec["answer"])
                self.assertEqual(data["board"], board)
                lit = data["solution"]
                self.assertEqual(sorted(lit),
                                 [i for i, value in enumerate(board) if value])
                self.assertTrue(check_answer("lightsout", spec["answer"], lit))
                self.assertTrue(
                    check_answer("lightsout", spec["answer"], list(reversed(lit)))
                )
                self.assertFalse(check_answer("lightsout", spec["answer"], []))
                self.assertFalse(
                    check_answer("lightsout", spec["answer"], lit[:-1])
                )
                self.assertFalse(
                    check_answer("lightsout", spec["answer"], lit + [size * size])
                )
                self.assertFalse(
                    check_answer("lightsout", spec["answer"], ["1"])
                )

    def test_minisudoku_valid_and_blank_count(self) -> None:
        for difficulty, blanks in (("easy", 4), ("normal", 5), ("hard", 6)):
            spec = generate_challenge("minisudoku", difficulty)
            payload = spec["payload"]
            puzzle = payload["puzzle"]
            solution = json.loads(spec["answer"])
            self.assertEqual(len(puzzle), 16)
            self.assertEqual(len(solution), 16)
            self.assertEqual(puzzle.count(0), blanks)
            self.assertEqual(payload["blanks"], blanks)
            for index, value in enumerate(puzzle):
                if value:
                    self.assertEqual(value, solution[index])
            for row in range(4):
                self.assertEqual(
                    sorted(solution[row * 4:row * 4 + 4]), [1, 2, 3, 4]
                )
            for col in range(4):
                self.assertEqual(
                    sorted(solution[row * 4 + col] for row in range(4)),
                    [1, 2, 3, 4],
                )
            for box_row in (0, 2):
                for box_col in (0, 2):
                    values = [
                        solution[r * 4 + c]
                        for r in (box_row, box_row + 1)
                        for c in (box_col, box_col + 1)
                    ]
                    self.assertEqual(sorted(values), [1, 2, 3, 4])
            self.assertTrue(check_answer("minisudoku", spec["answer"], solution))
            self.assertFalse(check_answer("minisudoku", spec["answer"], puzzle))
            wrong = list(solution)
            wrong[0] = wrong[0] % 4 + 1
            self.assertFalse(check_answer("minisudoku", spec["answer"], wrong))
            self.assertFalse(check_answer("minisudoku", spec["answer"], solution[:-1]))

    def test_slidepuzzle_generated_board_is_solvable(self) -> None:
        spec = generate_challenge("slidepuzzle")
        payload = spec["payload"]
        board = payload["board"]
        solved = json.loads(spec["answer"])
        self.assertEqual(payload["size"], 3)
        self.assertEqual(sorted(board), list(range(9)))
        self.assertNotEqual(board, solved)
        self.assertEqual(solved, [1, 2, 3, 4, 5, 6, 7, 8, 0])
        self.assertTrue(check_answer("slidepuzzle", spec["answer"], solved))
        self.assertFalse(check_answer("slidepuzzle", spec["answer"], board))
        self.assertFalse(check_answer("slidepuzzle", spec["answer"], solved[:-1]))
        # Tiles can slide from the scrambled board back to the solved state.
        from collections import deque

        queue = deque([(board, 0)])
        seen = {tuple(board)}
        found = False
        while queue:
            state, depth = queue.popleft()
            if state == solved:
                found = True
                break
            blank = state.index(0)
            row, col = divmod(blank, 3)
            for dr, dc in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                r, c = row + dr, col + dc
                if 0 <= r < 3 and 0 <= c < 3:
                    target = r * 3 + c
                    nxt = list(state)
                    nxt[blank], nxt[target] = nxt[target], nxt[blank]
                    key = tuple(nxt)
                    if key not in seen:
                        seen.add(key)
                        queue.append((nxt, depth + 1))
        self.assertTrue(found)

    def test_arcade_targets(self) -> None:
        for kind, target in (("breakout", 16), ("flappy", 10)):
            spec = generate_challenge(kind)
            self.assertEqual(spec["challenge_type"], kind)
            self.assertEqual(spec["payload"]["target"], target)
            self.assertTrue(check_answer(kind, spec["answer"], str(target)))
            self.assertFalse(check_answer(kind, spec["answer"], str(target - 1)))

    def test_sortbars_order_check(self) -> None:
        for difficulty, count in (("easy", 5), ("normal", 6), ("hard", 6)):
            spec = generate_challenge("sortbars", difficulty)
            payload = spec["payload"]
            items = payload["items"]
            sorted_values = json.loads(spec["answer"])
            self.assertEqual(payload["count"], count)
            self.assertEqual(len(items), count)
            self.assertEqual(sorted(items), sorted_values)
            self.assertTrue(all(a < b for a, b in zip(sorted_values, sorted_values[1:])))
            self.assertIn(payload["mode"], ("height", "shade"))
            self.assertTrue(check_answer("sortbars", spec["answer"], sorted_values))
            self.assertFalse(check_answer("sortbars", spec["answer"], list(reversed(sorted_values))))
            self.assertFalse(check_answer("sortbars", spec["answer"], sorted_values[:-1]))

    def test_rhythm_beats_and_timing_window(self) -> None:
        for difficulty, count in (("easy", 4), ("normal", 4), ("hard", 6)):
            spec = generate_challenge("rhythm", difficulty)
            payload = spec["payload"]
            beats = payload["beats"]
            window = payload["window_ms"]
            self.assertEqual(len(beats), count)
            self.assertEqual(beats[0], 600)
            self.assertEqual(beats, sorted(beats))
            for first, second in zip(beats, beats[1:]):
                self.assertGreaterEqual(second - first, 320)
                self.assertLessEqual(second - first, 620)
            self.assertGreaterEqual(window, 200)
            self.assertTrue(check_answer("rhythm", spec["answer"], beats))
            self.assertTrue(check_answer(
                "rhythm", spec["answer"], [b + window for b in beats]
            ))
            self.assertFalse(check_answer(
                "rhythm", spec["answer"], [b + window + 20 for b in beats]
            ))
            self.assertFalse(check_answer("rhythm", spec["answer"], beats[:-1]))
            self.assertFalse(check_answer("rhythm", spec["answer"], ["x"] * len(beats)))

    def test_sliders_tolerance_check(self) -> None:
        spec = generate_challenge("sliders", "normal")
        payload = spec["payload"]
        target = payload["target"]
        rgb = [target["r"], target["g"], target["b"]]
        tolerance = payload["tolerance"]
        self.assertGreaterEqual(tolerance, 39)
        self.assertTrue(all(0 <= value <= 255 for value in rgb))
        self.assertTrue(check_answer("sliders", spec["answer"], rgb))
        self.assertTrue(check_answer(
            "sliders", spec["answer"], [min(255, c + tolerance) for c in rgb]
        ))
        self.assertFalse(check_answer(
            "sliders", spec["answer"], [min(255, c + tolerance + 1) for c in rgb]
        ))
        self.assertFalse(check_answer("sliders", spec["answer"], rgb[:-1]))
        self.assertFalse(check_answer("sliders", spec["answer"], [256, 0, 0]))
        self.assertFalse(check_answer("sliders", spec["answer"], ["1", "2", "3"]))


class ChallengeParameterTests(unittest.TestCase):
    def test_parameterised_game_generation(self) -> None:
        snake = generate_challenge("snake", param=25)
        self.assertEqual(snake["payload"]["target"], 25)
        self.assertEqual(snake["answer"], "25")
        self.assertIn("25", snake["question"])
        self.assertTrue(check_answer("snake", snake["answer"], "25"))
        self.assertFalse(check_answer("snake", snake["answer"], "10"))

        dino = generate_challenge("dino", param=12)
        self.assertEqual(dino["payload"]["target"], 12)
        self.assertEqual(dino["answer"], "12")

        whac = generate_challenge("whac", param=20)
        self.assertEqual(whac["payload"]["target"], 20)

        game = generate_challenge("game2048", param=256)
        self.assertEqual(game["payload"]["target"], 256)
        self.assertEqual(game["answer"], "256")
        self.assertIn("256", game["question"])

        breakout = generate_challenge("breakout", param=8)
        self.assertEqual(breakout["payload"]["target"], 8)
        self.assertEqual(breakout["answer"], "8")

        flappy = generate_challenge("flappy", param=15)
        self.assertEqual(flappy["payload"]["target"], 15)
        self.assertEqual(flappy["answer"], "15")

    def test_parameterised_memory_puzzles(self) -> None:
        pattern = generate_challenge("pattern", pattern_size=9)
        self.assertEqual(pattern["payload"]["size"], 9)
        self.assertEqual(len(pattern["payload"]["target"]), 12)

        simon = generate_challenge("simon", param=7)
        self.assertEqual(simon["payload"]["length"], 7)
        self.assertEqual(len(simon["payload"]["sequence"]), 7)

        tile = generate_challenge("tileflip", param=4)
        self.assertEqual(tile["payload"]["pairs"], 4)
        self.assertEqual(len(tile["payload"]["cards"]), 8)
        self.assertEqual(len(set(tile["payload"]["cards"])), 4)

        stroop = generate_challenge("stroop", param=9)
        self.assertEqual(stroop["payload"]["streak"], 9)
        self.assertEqual(len(stroop["payload"]["trials"]), 9)

        schulte = generate_challenge("schulte", param=5)
        self.assertEqual(schulte["payload"]["size"], 5)
        self.assertEqual(len(schulte["payload"]["numbers"]), 25)

    def test_out_of_range_parameter_falls_back_to_default(self) -> None:
        self.assertEqual(generate_challenge("snake", param=999)["payload"]["target"], 10)
        self.assertEqual(generate_challenge("pattern", pattern_size=5)["payload"]["size"], 3)


class ChoiceSequenceTests(unittest.TestCase):
    def test_choice_question_count_payload(self) -> None:
        pool = [
            {"id": 1, "question": "Q1", "answer": "A", "kind": "choice",
             "options": json.dumps(["A", "B"])},
            {"id": 2, "question": "Q2", "answer": "B", "kind": "choice",
             "options": json.dumps(["A", "B"])},
        ]
        spec = generate_challenge("choice", "normal", pool, param=3)
        self.assertEqual(spec["payload"]["choice_total"], 3)
        self.assertEqual(spec["payload"]["choice_index"], 1)
        self.assertEqual(spec["payload"]["choice_remaining"], 2)
        single = generate_challenge("choice", "normal", pool, param=1)
        self.assertNotIn("choice_total", single["payload"])
