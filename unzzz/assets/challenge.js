/* unzzz wake-up challenge — runs on the phone that opens a shortlink. */
(() => {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const token = decodeURIComponent(location.pathname.split("/").filter(Boolean).pop() || "");
  const S = {
    data: null, offset: 0, timer: null, submitting: false,
    revealUntil: 0, noticeDismissed: "", noticeTimer: null,
    noticeKey: "", noticeDeadline: 0, epoch: 0, rerollErrorTimer: null,
    gameTimers: [], gameTimeouts: [], gameFrames: new Set(),
    selection: { choice: null, color: null, cells: new Set() },
  };

  const UI_THEMES = ["green", "red", "yellow", "blue", "violet"];

  function applyTheme(theme) {
    document.documentElement.dataset.theme = UI_THEMES.includes(theme) ? theme : "green";
  }

  const COLOR_HEX = {
    red: "#ff5c5c", orange: "#ff9f43", yellow: "#ffe066", lime: "#c8ff5e",
    green: "#4ade80", teal: "#2dd4bf", cyan: "#67e8f9", blue: "#60a5fa",
    indigo: "#818cf8", violet: "#c084fc", pink: "#f472b6", brown: "#b08968",
  };

  const STRUCTURED_TYPES = new Set([
    "simon", "stroop", "schulte", "lightsout", "minisudoku",
    "slidepuzzle", "sortbars", "rhythm", "sliders",
  ]);

  function colorLabel(key) {
    const name = String(key || "").charAt(0).toUpperCase() + String(key || "").slice(1);
    return window.UNZZZ_I18N?.t(name) || name;
  }

  function colorHex(key) {
    return COLOR_HEX[key] || "#e9f0ea";
  }

  const esc = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));

  function setHeader(eyebrow, headline, sub) {
    $("#eyebrow").textContent = eyebrow;
    $("#headline").textContent = headline;
    $("#sub").textContent = sub;
  }

  function tz() { return S.data?.timezone || undefined; }

  function fmtHM(ts) {
    if (!ts) return "--:--";
    return new Intl.DateTimeFormat(window.UNZZZ_I18N?.locale, {
      timeZone: tz(), hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).format(new Date(ts * 1000));
  }

  function fmtClock(ts) {
    return new Intl.DateTimeFormat(window.UNZZZ_I18N?.locale, {
      timeZone: tz(), hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    }).format(new Date(ts * 1000));
  }

  function tick() {
    $("#clock").textContent = fmtClock(Date.now() / 1000 + S.offset);
  }

  function greeting() {
    const hour = Number(new Intl.DateTimeFormat(window.UNZZZ_I18N?.locale, {
      timeZone: tz(), hour: "2-digit", hourCycle: "h23",
    }).format(new Date(Date.now() + S.offset * 1000)));
    if (hour < 12) return "Good morning";
    if (hour < 18) return "Good afternoon";
    return "Good evening";
  }

  function stateWord(state) {
    return ({
      completed: "answered by everyone",
      stopped: "stopped by an admin",
      expired: "timed out",
      interrupted: "interrupted by a server restart",
      missed: "missed",
      snoozed: "snoozed",
      skipped: "skipped",
    }[state] || state);
  }

  function progressText(data) {
    const base = data.completion_mode === "count"
      ? `${data.answered_count}/${data.target_count} needed · ${data.total} selected`
      : `${data.answered_count} of ${data.total} answered`;
    return data.required > 1
      ? `${base} · ${data.solved}/${data.required} for you`
      : base;
  }

  function progressPercent(data) {
    if (data.completion_mode === "count") {
      return data.target_count ? Math.min(100, Math.round((data.answered_count / data.target_count) * 100)) : 0;
    }
    return data.total ? Math.round((data.answered_count / data.total) * 100) : 0;
  }

  function participantsHtml(data, withProgress = true) {
    const pct = progressPercent(data);
    const rows = data.participants.map((p) => `
      <li class="participant${p.answered ? " done" : ""}${p.you ? " you" : ""}">
        <span class="p-check">✓</span>
        <span class="p-name">${esc(p.name)}${p.you ? " (you)" : ""}</span>
        <span class="p-status">${p.answered
          ? "answered " + fmtHM(p.answered_at)
          : (p.required > 1 ? `${p.solved || 0}/${p.required} passed` : "waiting")}</span>
      </li>`).join("");
    return `
      ${withProgress ? `
        <div class="challenge-progress">
          <div class="row between">
            <span class="muted small">${esc(progressText(data))}</span>
            <span class="muted small">${pct}%</span>
          </div>
          <div class="progress"><span class="progress-fill" data-progress="${pct}"></span></div>
        </div>` : ""}
      <ul class="participant-list">${rows}</ul>`;
  }

  function applyProgressWidths() {
    document.querySelectorAll("[data-progress]").forEach((el) => {
      el.style.width = `${Number(el.dataset.progress) || 0}%`;
    });
  }

  function resetSelection() {
    S.selection = { choice: null, color: null, cells: new Set() };
  }

  function stopChallengeTimers() {
    for (const id of S.gameTimers) clearInterval(id);
    S.gameTimers = [];
    for (const id of S.gameTimeouts) clearTimeout(id);
    S.gameTimeouts = [];
    for (const id of S.gameFrames) cancelAnimationFrame(id);
    S.gameFrames.clear();
  }

  function gameInterval(fn, ms) {
    const id = setInterval(fn, ms);
    S.gameTimers.push(id);
    return id;
  }

  function gameTimeout(fn, ms) {
    const id = setTimeout(fn, ms);
    S.gameTimeouts.push(id);
    return id;
  }

  function patternGridHtml(size, target, interactive) {
    const on = new Set(target || []);
    const cells = [];
    for (let i = 0; i < size * size; i++) {
      if (interactive) {
        cells.push(`<button class="paint-cell" type="button" data-cell="${i}" aria-label="Cell ${i + 1}"></button>`);
      } else {
        cells.push(`<span class="paint-cell${on.has(i) ? " on" : ""}"></span>`);
      }
    }
    return cells.join("");
  }

  function answerAreaHtml(data) {
    const type = data.challenge_type || (data.answer_type === "text" ? "text" : "math");
    const payload = data.payload || {};
    const attempts = data.attempts || 0;
    const feedback = `<p class="feedback" id="feedback">${attempts ? `${attempts} wrong ${attempts === 1 ? "try" : "tries"} — here is a fresh one.` : ""}</p>`;
    if (type === "choice" && Array.isArray(payload.options) && payload.options.length) {
      const choiceTotal = Number(payload.choice_total) || 0;
      const choiceIndex = Number(payload.choice_index) || 0;
      const choiceProgress = choiceTotal > 1
        ? `<p class="muted small choice-progress">Question ${choiceIndex} of ${choiceTotal}</p>`
        : "";
      return `<div class="question-box" id="answer-area">
        ${choiceProgress}
        <div class="choice-grid">${payload.options.map((opt) =>
          `<button class="choice-option" type="button" data-choice="${esc(opt)}" aria-pressed="false">${esc(opt)}</button>`
        ).join("")}</div>
        <form id="answer-form" autocomplete="off"><button class="btn primary wide" type="submit" id="answer-btn">Answer</button></form>
        ${feedback}
      </div>`;
    }
    if (type === "color" && payload.target && Array.isArray(payload.options)) {
      return `<div class="question-box" id="answer-area">
        <div class="color-target-wrap">
          <span class="swatch color-${esc(payload.target.key)}"></span>
          <div><div class="color-target-label">Target colour</div><div class="color-target-name">Match the swatch</div></div>
        </div>
        <div class="color-grid">${payload.options.map((c) =>
          `<button class="color-option" type="button" data-color="${esc(c.key)}" aria-pressed="false"><span class="swatch color-${esc(c.key)}"></span><span>${esc(c.name)}</span></button>`
        ).join("")}</div>
        <form id="answer-form" autocomplete="off"><button class="btn primary wide" type="submit" id="answer-btn">Answer</button></form>
        ${feedback}
      </div>`;
    }
    if (type === "pattern" && payload.target) {
      const size = Number(payload.size) || 3;
      return `<div class="question-box" id="answer-area">
        <div class="paint-row">
          <div class="paint-section"><span class="paint-label">Target</span><div class="paint-grid target paint-size-${size}">${patternGridHtml(size, payload.target, false)}</div></div>
          <div class="paint-section"><span class="paint-label">Your pattern</span><div class="paint-grid paint-size-${size}" id="paint-grid">${patternGridHtml(size, [], true)}</div></div>
        </div>
        <form id="answer-form" autocomplete="off"><button class="btn primary wide" type="submit" id="answer-btn">Answer</button></form>
        ${feedback}
      </div>`;
    }
    if (type === "hold") {
      const seconds = Number(payload.seconds) || 5;
      return `<div class="question-box" id="answer-area">
        <div class="hold-wrap">
          <div class="hold-ring" id="hold-ring"><span id="hold-count">${seconds}</span></div>
          <button class="btn primary wide" type="button" id="hold-btn" data-hold-seconds="${seconds}">Press and hold</button>
          <p class="muted small">Keep holding until the ring completes.</p>
        </div>
        <form id="answer-form" autocomplete="off">
          <input id="answer" type="hidden" value="">
          <button class="btn primary" type="submit" id="answer-btn" hidden>Answer</button>
        </form>
        ${feedback}
      </div>`;
    }
    if (type === "typing") {
      const phrase = payload.phrase || data.question || "";
      return `<div class="question-box" id="answer-area">
        <div class="typing-phrase" id="typing-phrase" data-i18n-skip>${esc(phrase)}</div>
        <p class="muted small">Copy and paste are disabled for this challenge.</p>
        <form class="answer-form" id="answer-form" autocomplete="off">
          <input id="answer" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" aria-label="Type the phrase" placeholder="Type the phrase exactly" data-i18n-skip required>
          <button class="btn primary" type="submit" id="answer-btn">Answer</button>
        </form>
        ${feedback}
      </div>`;
    }
    if (type === "dice") {
      const target = Number(payload.target) || 1;
      const maxTries = Number(payload.max_tries) || 5;
      const tries = Math.min(maxTries, (attempts || 0) + 1);
      return `<div class="question-box" id="answer-area">
        <div class="dice-wrap">
          <div class="dice-target">Target: <strong>${target}</strong></div>
          <div class="dice-face" id="dice-face" aria-label="Dice result"><span class="dice-number" id="dice-number">?</span></div>
          <p class="muted small">Try ${tries} of ${maxTries} — the fifth try is guaranteed.</p>
          <button class="btn primary wide" type="button" id="dice-roll">Roll the die</button>
        </div>
        <form id="answer-form" autocomplete="off">
          <input id="answer" type="hidden" value="">
          <button class="btn primary" type="submit" id="answer-btn" hidden>Answer</button>
        </form>
        ${feedback}
      </div>`;
    }
    if (type === "snake") {
      const target = Number(payload.target) || 10;
      return `<div class="question-box" id="answer-area">
        <div class="game-hud"><span>Apples <strong id="snake-score">0</strong> / ${target}</span><span class="muted small">Eat ${target} apples.</span></div>
        <div class="game-frame snake-frame">
          <canvas id="snake-canvas" width="288" height="288" class="snake-canvas" aria-label="Snake game"></canvas>
          <div class="game-overlay" id="snake-overlay"><button class="btn primary" type="button" id="snake-start">Start game</button></div>
        </div>
        <p class="muted small" id="snake-status">Swipe the board, or use arrow keys / WASD.</p>
        <form id="answer-form" autocomplete="off"><input id="answer" type="hidden" value=""><button class="btn primary" type="submit" id="answer-btn" hidden>Answer</button></form>
        ${feedback}
      </div>`;
    }
    if (type === "whac") {
      const target = Number(payload.target) || 10;
      return `<div class="question-box" id="answer-area">
        <div class="game-hud"><span>Moles <strong id="whac-score">0</strong> / ${target}</span><span class="muted small">Tap the mole.</span></div>
        <div class="whac-grid" id="whac-grid">${Array.from({ length: 9 }, (_, i) => `<button class="whac-hole" type="button" data-whac="${i}" aria-label="Hole ${i + 1}"></button>`).join("")}</div>
        <p class="muted small" id="whac-status">Hit ${target} moles.</p>
        <form id="answer-form" autocomplete="off"><input id="answer" type="hidden" value=""><button class="btn primary" type="submit" id="answer-btn" hidden>Answer</button></form>
        ${feedback}
      </div>`;
    }
    if (type === "dino") {
      const target = Number(payload.target) || 15;
      return `<div class="question-box" id="answer-area">
        <div class="game-hud"><span>Jumped <strong id="dino-score">0</strong> / ${target}</span><span class="muted small">Tap or hold to jump higher.</span></div>
        <canvas id="dino-canvas" width="480" height="170" class="dino-canvas" aria-label="Dino run game"></canvas>
        <p class="muted small" id="dino-status">Tap for a short jump, hold for a higher jump.</p>
        <form id="answer-form" autocomplete="off"><input id="answer" type="hidden" value=""><button class="btn primary" type="submit" id="answer-btn" hidden>Answer</button></form>
        ${feedback}
      </div>`;
    }
    if (type === "game2048") {
      const target = Number(payload.target) || 128;
      return `<div class="question-box" id="answer-area">
        <div class="g2048-wrap">
          <div class="g2048-head">
            <span>Score <strong id="g2048-score">0</strong></span>
            <span class="muted small">Target: ${target}</span>
          </div>
          <div class="g2048-board" id="game2048-board" role="grid" aria-label="2048 board"></div>
          <div class="row between">
            <span class="muted small" id="g2048-status">Use arrow keys or swipe.</span>
            <button class="btn ghost tiny" type="button" id="g2048-restart">Restart</button>
          </div>
        </div>
        <form id="answer-form" autocomplete="off">
          <input id="answer" type="hidden" value="">
          <button class="btn primary" type="submit" id="answer-btn" hidden>Answer</button>
        </form>
        ${feedback}
      </div>`;
    }
    if (type === "simon") {
      const length = Number(payload.length) || 5;
      const pads = Array.from({ length: 4 }, (_, i) =>
        `<button class="simon-pad simon-pad-${i}" type="button" data-simon-pad="${i}" aria-label="Pad ${i + 1}"></button>`
      ).join("");
      return `<div class="question-box" id="answer-area">
        <div class="game-hud"><span>Length <strong id="simon-length">${length}</strong></span><span class="muted small" id="simon-status">Watch…</span></div>
        <div class="simon-grid" id="simon-grid">${pads}</div>
        <form id="answer-form" autocomplete="off"><input id="answer" type="hidden" value=""><button class="btn primary" type="submit" id="answer-btn" hidden>Answer</button></form>
        ${feedback}
      </div>`;
    }
    if (type === "tileflip") {
      const pairs = Number(payload.pairs) || 8;
      const cards = Array.isArray(payload.cards) ? payload.cards : [];
      return `<div class="question-box" id="answer-area">
        <div class="game-hud"><span>Pairs <strong id="tileflip-score">0</strong> / ${pairs}</span><span class="muted small" id="tileflip-status">Find all pairs.</span></div>
        <div class="tileflip-grid" id="tileflip-grid">${cards.map((_, i) =>
          `<button class="tileflip-card" type="button" data-tileflip="${i}" aria-label="Card ${i + 1}"><span class="tileflip-face">?</span></button>`
        ).join("")}</div>
        <form id="answer-form" autocomplete="off"><input id="answer" type="hidden" value=""><button class="btn primary" type="submit" id="answer-btn" hidden>Answer</button></form>
        ${feedback}
      </div>`;
    }
    if (type === "stroop") {
      const streak = Number(payload.streak) || 6;
      return `<div class="question-box" id="answer-area">
        <div class="game-hud"><span>Streak <strong id="stroop-streak">0</strong> / <span id="stroop-needed">${streak}</span></span><span class="muted small" id="stroop-status">Tap the ink colour.</span></div>
        <div class="stroop-stage"><div class="stroop-word" id="stroop-word" data-i18n-skip></div></div>
        <div class="stroop-options" id="stroop-options"></div>
        <p class="muted small">Ignore what the word says — tap the colour it is printed in.</p>
        <form id="answer-form" autocomplete="off"><input id="answer" type="hidden" value=""><button class="btn primary" type="submit" id="answer-btn" hidden>Answer</button></form>
        ${feedback}
      </div>`;
    }
    if (type === "schulte") {
      const size = Number(payload.size) || 4;
      const numbers = Array.isArray(payload.numbers) ? payload.numbers : [];
      return `<div class="question-box" id="answer-area">
        <div class="game-hud"><span>Next <strong id="schulte-next">1</strong></span><span class="muted small" id="schulte-status">Start with 1.</span></div>
        <div class="schulte-grid schulte-size-${size}" id="schulte-grid">${numbers.map((n, i) =>
          `<button class="schulte-cell" type="button" data-schulte="${esc(n)}" data-index="${i}">${esc(n)}</button>`
        ).join("")}</div>
        <form id="answer-form" autocomplete="off"><input id="answer" type="hidden" value=""><button class="btn primary" type="submit" id="answer-btn" hidden>Answer</button></form>
        ${feedback}
      </div>`;
    }
    if (type === "lightsout") {
      const size = Number(payload.size) || 4;
      const board = Array.isArray(payload.board) ? payload.board : [];
      return `<div class="question-box" id="answer-area">
        <div class="game-hud"><span>Lights on <strong id="lights-count">0</strong></span><span class="muted small" id="lights-status">Tap each lit light to turn it off.</span></div>
        <div class="lights-grid lights-size-${size}" id="lights-grid">${board.map((on, i) =>
          `<button class="light-cell${on ? " on" : ""}" type="button" data-light="${i}" aria-pressed="${on ? "true" : "false"}" aria-label="Light ${i + 1}"></button>`
        ).join("")}</div>
        <form id="answer-form" autocomplete="off"><input id="answer" type="hidden" value=""><button class="btn primary" type="submit" id="answer-btn" hidden>Answer</button></form>
        ${feedback}
      </div>`;
    }
    if (type === "minisudoku") {
      const puzzle = Array.isArray(payload.puzzle) ? payload.puzzle : [];
      const cells = puzzle.map((value, i) => value
        ? `<button class="sudoku-cell fixed" type="button" disabled data-sudoku-cell="${i}">${esc(value)}</button>`
        : `<button class="sudoku-cell" type="button" data-sudoku-cell="${i}" aria-label="Row ${Math.floor(i / 4) + 1} column ${i % 4 + 1}"></button>`
      ).join("");
      const digits = [1, 2, 3, 4].map((n) =>
        `<button class="sudoku-key" type="button" data-sudoku-digit="${n}">${n}</button>`
      ).join("");
      return `<div class="question-box" id="answer-area">
        <div class="sudoku-wrap">
          <div class="sudoku-grid" id="sudoku-grid">${cells}</div>
          <div class="sudoku-pad" id="sudoku-pad">${digits}</div>
          <div class="row between sudoku-tools">
            <span class="muted small" id="sudoku-status">Select a blank cell.</span>
            <button class="btn ghost tiny" type="button" id="sudoku-clear">Clear</button>
          </div>
        </div>
        <form id="answer-form" autocomplete="off"><input id="answer" type="hidden" value=""><button class="btn primary wide" type="submit" id="answer-btn">Check</button></form>
        ${feedback}
      </div>`;
    }
    if (type === "slidepuzzle") {
      const size = Number(payload.size) || 3;
      const board = Array.isArray(payload.board) ? payload.board : [];
      return `<div class="question-box" id="answer-area">
        <div class="game-hud"><span>Moves <strong id="slide-moves">0</strong></span><span class="muted small" id="slide-status">Tap a tile next to the gap.</span></div>
        <div class="slide-grid slide-size-${size}" id="slide-grid">${board.map((value, i) =>
          `<button class="slide-tile${value ? "" : " blank"}" type="button" data-slide-pos="${i}" aria-label="${value ? `Tile ${value}` : "Empty space"}">${value || ""}</button>`
        ).join("")}</div>
        <form id="answer-form" autocomplete="off"><input id="answer" type="hidden" value=""><button class="btn primary" type="submit" id="answer-btn" hidden>Answer</button></form>
        ${feedback}
      </div>`;
    }
    if (type === "breakout") {
      const target = Number(payload.target) || 16;
      return `<div class="question-box" id="answer-area">
        <div class="game-hud"><span>Bricks <strong id="breakout-score">0</strong> / ${target}</span><span class="muted small" id="breakout-status">Drag the paddle.</span></div>
        <div class="game-frame">
          <canvas id="breakout-canvas" width="320" height="420" class="breakout-canvas" aria-label="Brick breaker game"></canvas>
          <div class="game-overlay" id="breakout-overlay"><button class="btn primary" type="button" id="breakout-start">Start game</button></div>
        </div>
        <p class="muted small" id="breakout-hint">Drag left and right to move the paddle.</p>
        <form id="answer-form" autocomplete="off"><input id="answer" type="hidden" value=""><button class="btn primary" type="submit" id="answer-btn" hidden>Answer</button></form>
        ${feedback}
      </div>`;
    }
    if (type === "flappy") {
      const target = Number(payload.target) || 10;
      return `<div class="question-box" id="answer-area">
        <div class="game-hud"><span>Gaps <strong id="flappy-score">0</strong> / ${target}</span><span class="muted small" id="flappy-status">Tap to fly.</span></div>
        <div class="game-frame">
          <canvas id="flappy-canvas" width="320" height="420" class="flappy-canvas" aria-label="Flappy tap game"></canvas>
          <div class="game-overlay" id="flappy-overlay"><button class="btn primary" type="button" id="flappy-start">Start game</button></div>
        </div>
        <p class="muted small" id="flappy-hint">Tap the screen or press Space to flap.</p>
        <form id="answer-form" autocomplete="off"><input id="answer" type="hidden" value=""><button class="btn primary" type="submit" id="answer-btn" hidden>Answer</button></form>
        ${feedback}
      </div>`;
    }
    if (type === "sortbars") {
      return `<div class="question-box" id="answer-area">
        <div class="sortbars-wrap">
          <div class="sortbars" id="sortbars"></div>
          <p class="muted small" id="sortbars-status">Tap two bars to swap them.</p>
        </div>
        <form id="answer-form" autocomplete="off"><input id="answer" type="hidden" value=""><button class="btn primary wide" type="submit" id="answer-btn">Check</button></form>
        ${feedback}
      </div>`;
    }
    if (type === "rhythm") {
      const beats = Array.isArray(payload.beats) ? payload.beats : [];
      return `<div class="question-box" id="answer-area">
        <div class="game-hud"><span>Beats <strong id="rhythm-count">${beats.length}</strong></span><span class="muted small" id="rhythm-status">Watch…</span></div>
        <div class="rhythm-wrap">
          <div class="rhythm-bar" id="rhythm-bar"><span class="rhythm-pulse" id="rhythm-pulse"></span></div>
          <button class="btn primary wide rhythm-pad" type="button" id="rhythm-pad">Tap here</button>
          <button class="btn ghost tiny" type="button" id="rhythm-retry" hidden>Try again</button>
        </div>
        <form id="answer-form" autocomplete="off"><input id="answer" type="hidden" value=""><button class="btn primary" type="submit" id="answer-btn" hidden>Answer</button></form>
        ${feedback}
      </div>`;
    }
    if (type === "sliders") {
      return `<div class="question-box" id="answer-area">
        <div class="sliders-wrap" id="sliders-wrap">
          <div class="slider-swatches">
            <div class="slider-swatch"><span class="muted small">Target</span><span class="slider-chip" id="slider-target"></span></div>
            <div class="slider-swatch"><span class="muted small">Yours</span><span class="slider-chip" id="slider-preview"></span></div>
          </div>
          <label class="slider-row"><span>R</span><input type="range" min="0" max="255" value="128" id="slider-r" aria-label="Red"></label>
          <label class="slider-row"><span>G</span><input type="range" min="0" max="255" value="128" id="slider-g" aria-label="Green"></label>
          <label class="slider-row"><span>B</span><input type="range" min="0" max="255" value="128" id="slider-b" aria-label="Blue"></label>
          <p class="muted small" id="slider-status">Match the target colour within the tolerance.</p>
        </div>
        <form id="answer-form" autocomplete="off"><input id="answer" type="hidden" value=""><button class="btn primary wide" type="submit" id="answer-btn">Check</button></form>
        ${feedback}
      </div>`;
    }
    const isText = type === "text";
    const inputAttrs = isText
      ? 'type="text" autocomplete="off" enterkeyhint="done" aria-label="Your answer" placeholder="Your answer"'
      : 'type="text" inputmode="numeric" pattern="-?[0-9]*" autocomplete="off" enterkeyhint="done" aria-label="Your answer" placeholder="?"';
    return `<div class="question-box" id="answer-area">
      <form class="answer-form" id="answer-form" autocomplete="off">
        <input id="answer" ${inputAttrs} required>
        <button class="btn primary" type="submit" id="answer-btn">Answer</button>
      </form>
      ${feedback}
    </div>`;
  }

  function render() {
    const data = S.data;
    if (!data) return;
    const rerollBtn = $("#reroll-btn");
    if (rerollBtn) rerollBtn.hidden = !data.reroll_available;
    if (data.reroll_available) {
      const rerollError = $("#reroll-error");
      if (rerollError) {
        rerollError.hidden = true;
        rerollError.textContent = "";
      }
    }
    stopChallengeTimers();
    const activeNoticeKey = (
      data.state === "ringing" && !data.answered && data.payload?.notice
    ) ? JSON.stringify([data.question, data.payload]) : "";
    if (!activeNoticeKey) {
      if (S.noticeTimer) {
        clearTimeout(S.noticeTimer);
        S.noticeTimer = null;
      }
      S.noticeKey = "";
      S.noticeDeadline = 0;
    }

    if (data.state !== "ringing") {
      stopPolling();
      const done = data.state === "completed";
      $("#content").innerHTML = `
        <div class="challenge-result">
          <div class="result-icon${done ? "" : " bad"}">${done ? "✓" : "⌛"}</div>
          <h2>${done ? "Alarm silenced" : "The alarm stopped"}</h2>
          <p>${done
            ? (data.completion_mode === "count"
              ? `The finish target was reached. ${greeting()}, ${esc(data.user_name)}.`
              : `Everyone answered. ${greeting()}, ${esc(data.user_name)}.`)
            : `This alarm was ${esc(stateWord(data.state))}${data.stop_reason ? " — " + esc(data.stop_reason) : ""}.`}</p>
        </div>
        ${participantsHtml(data)}`;
      setHeader(
        data.alarm_label,
        done ? "All clear." : "Too late.",
        done ? "The sound has stopped for everyone." : "You can close this page."
      );
      applyProgressWidths();
      document.title = window.UNZZZ_I18N?.t(done ? "Alarm silenced · unzzz" : "Alarm over · unzzz") || (done ? "Alarm silenced · unzzz" : "Alarm over · unzzz");
      return;
    }

    if (data.answered) {
      const remaining = data.completion_mode === "count"
        ? Math.max(0, data.target_count - data.answered_count)
        : Math.max(0, data.total - data.answered_count);
      const allDone = remaining <= 0;
      $("#content").innerHTML = `
        <div class="challenge-result">
          <div class="result-icon">✓</div>
          <h2>${allDone ? "Alarm silenced" : "That's you done"}</h2>
          <p>${allDone
            ? (data.completion_mode === "count"
              ? `Enough answers were reached. ${greeting()}, ${esc(data.user_name)}.`
              : `Everyone answered. ${greeting()}, ${esc(data.user_name)}.`)
            : (data.completion_mode === "count"
              ? `Waiting for ${remaining} more ${remaining === 1 ? "answer" : "answers"} — it stops after ${data.target_count}.`
              : `Waiting for ${remaining} more ${remaining === 1 ? "person" : "people"}. The alarm keeps ringing until everyone answers.`)}</p>
        </div>
        ${participantsHtml(data)}`;
      setHeader(data.alarm_label, `You're up, ${data.user_name}.`, "This link is now a spectator view of the challenge.");
      applyProgressWidths();
      document.title = window.UNZZZ_I18N?.t(allDone ? "Alarm silenced · unzzz" : "Waiting for others · unzzz") || (allDone ? "Alarm silenced · unzzz" : "Waiting for others · unzzz");
      if (allDone) stopPolling();
      return;
    }

    const notice = data.payload?.notice;
    if (notice) {
      const noticeKey = activeNoticeKey;
      if (S.noticeDismissed !== noticeKey) {
        const seconds = Math.max(1, Number(data.payload?.notice_seconds) || 3);
        if (S.noticeKey !== noticeKey || !S.noticeDeadline) {
          S.noticeKey = noticeKey;
          S.noticeDeadline = Date.now() + seconds * 1000;
        }
        const remaining = Math.max(
          1, Math.ceil((S.noticeDeadline - Date.now()) / 1000)
        );
        $("#content").innerHTML = `
          <div class="challenge-result notice-page">
            <div class="result-icon">⏳</div>
            <h2>Challenge reminder</h2>
            <p>${esc(notice)}</p>
            <p class="muted small">Starting a random challenge in ${remaining} second${remaining === 1 ? "" : "s"}…</p>
          </div>`;
        setHeader(
          data.alarm_label,
          `Wake up, ${data.user_name}.`,
          "No questions are configured — switching to an available challenge."
        );
        document.title = window.UNZZZ_I18N?.t("Wake up · unzzz") || "Wake up · unzzz";
        if (!S.noticeTimer) {
          const delay = Math.max(0, S.noticeDeadline - Date.now());
          S.noticeTimer = setTimeout(() => {
            S.noticeTimer = null;
            S.noticeDismissed = noticeKey;
            S.noticeKey = "";
            S.noticeDeadline = 0;
            render();
          }, delay);
        }
        return;
      }
    } else {
      S.noticeDismissed = "";
    }

    // Ringing, not answered yet.
    resetSelection();
    document.body.classList.toggle("hold-active", data.challenge_type === "hold");
    S.holdDone = false;
    S.game2048 = null;
    S.diceRolled = false;
    const question = data.question || "";
    const longQuestion = question.length > 22 ? " long" : "";
    const finishText = data.required > 1
      ? `Each person must pass ${data.required} challenges.`
      : (data.completion_mode === "count"
        ? `The alarm stops after ${data.target_count} correct ${data.target_count === 1 ? "answer" : "answers"}.`
        : "Everyone selected has to answer.");
    $("#content").innerHTML = `
      <div class="question${longQuestion}" id="question"${(data.challenge_type === "text" || data.challenge_type === "choice" || data.challenge_type === "typing") ? " data-i18n-skip" : ""}>${esc(question || "…")}</div>
      ${answerAreaHtml(data)}
      <div id="participants">${participantsHtml(data)}</div>`;
    setHeader(
      data.alarm_label,
      `Wake up, ${data.user_name}.`,
      "Solve the challenge to silence the alarm."
    );
    $("#content").insertAdjacentHTML("beforeend",
      `<p class="muted small">The alarm gives up around ${fmtHM(data.ends_at)}. ${esc(finishText)}</p>`);
    document.title = window.UNZZZ_I18N?.t("Wake up · unzzz") || "Wake up · unzzz";
    applyProgressWidths();
    $("#answer-form").addEventListener("submit", submitAnswer);
    const holdButton = $("#hold-btn");
    if (holdButton) bindHold(holdButton);
    const diceButton = $("#dice-roll");
    if (diceButton) bindDice(diceButton, data);
    const gameBoard = $("#game2048-board");
    if (gameBoard) bind2048(gameBoard, data);
    if ($("#snake-canvas")) bindSnake(data);
    if ($("#whac-grid")) bindWhac(data);
    if ($("#dino-canvas")) bindDino(data);
    if ($("#simon-grid")) bindSimon(data);
    if ($("#tileflip-grid")) bindTileflip(data);
    if ($("#stroop-options")) bindStroop(data);
    if ($("#schulte-grid")) bindSchulte(data);
    if ($("#lights-grid")) bindLightsout(data);
    if ($("#sudoku-grid")) bindMinisudoku(data);
    if ($("#slide-grid")) bindSlidepuzzle(data);
    if ($("#breakout-canvas")) bindBreakout(data);
    if ($("#flappy-canvas")) bindFlappy(data);
    if ($("#sortbars")) bindSortbars(data);
    if ($("#rhythm-bar")) bindRhythm(data);
    if ($("#sliders-wrap")) bindSliders(data);
    const field = $("#answer");
    if (field) setTimeout(() => field.focus(), 40);
  }

  function bindHold(button) {
    const seconds = Number(button.dataset.holdSeconds) || 5;
    let timer = null;
    let pointerId = null;
    let remaining = seconds;
    const count = $("#hold-count");
    const ring = $("#hold-ring");
    const stop = (cancelled = true) => {
      if (timer) clearInterval(timer);
      timer = null;
      pointerId = null;
      remaining = seconds;
      if (count) count.textContent = String(seconds);
      if (ring) ring.classList.remove("holding");
      if (cancelled && !S.holdDone) {
        button.textContent = "Press and hold";
        button.disabled = false;
      }
    };
    const start = (event) => {
      if (event) event.preventDefault();
      if (timer || S.holdDone) return;
      if (event && event.pointerType === "mouse" && event.button !== 0) return;
      pointerId = event?.pointerId ?? null;
      if (pointerId != null) {
        try { button.setPointerCapture(pointerId); } catch (_err) { /* noop */ }
      }
      remaining = seconds;
      button.textContent = "Keep holding…";
      if (ring) ring.classList.add("holding");
      timer = setInterval(() => {
        remaining -= 1;
        if (count) count.textContent = String(Math.max(0, remaining));
        if (remaining <= 0) {
          clearInterval(timer);
          timer = null;
          S.holdDone = true;
          button.textContent = "Passed";
          button.disabled = true;
          const form = $("#answer-form");
          if (form) form.requestSubmit();
        }
      }, 1000);
    };
    button.addEventListener("pointerdown", start);
    button.addEventListener("pointerup", () => { if (!S.holdDone) stop(); });
    button.addEventListener("pointercancel", () => { if (!S.holdDone) stop(); });
    button.addEventListener("lostpointercapture", () => { if (!S.holdDone) stop(); });
    button.addEventListener("pointerleave", (event) => {
      // Touch pointers are captured; leaving the element while still holding
      // should not cancel. Mouse users get a leave-to-cancel affordance.
      if (event.pointerType === "mouse" && !S.holdDone) stop();
    });
    button.addEventListener("contextmenu", (event) => event.preventDefault());
  }

  function bindDice(button, data) {
    button.addEventListener("click", () => {
      if (S.diceRolled) return;
      const payload = data.payload || {};
      const target = Number(payload.target) || 1;
      const maxTries = Number(payload.max_tries) || 5;
      const attempt = Math.min(maxTries, (Number(data.attempts) || 0) + 1);
      const roll = attempt >= maxTries ? target : 1 + Math.floor(Math.random() * 6);
      S.diceRolled = true;
      button.disabled = true;
      const face = $("#dice-face");
      const number = $("#dice-number");
      if (number) number.textContent = String(roll);
      if (face) {
        face.classList.remove("rolling");
        void face.offsetWidth;
        face.classList.add("rolling");
      }
      const input = $("#answer");
      if (input) input.value = String(roll);
      setTimeout(() => {
        const form = $("#answer-form");
        if (form) form.requestSubmit();
      }, 650);
    });
  }

  // Typing-test copy/paste protection. This is intentionally broad inside the
  // answer area so the phrase cannot be copied into the input.
  function finishGame(value, statusEl, message) {
    stopChallengeTimers();
    const input = $("#answer");
    if (input) input.value = String(value);
    if (statusEl) statusEl.textContent = message;
    setTimeout(() => $("#answer-form")?.requestSubmit(), 350);
  }

  function bindSnake(data) {
    const canvas = $("#snake-canvas");
    const ctx = canvas?.getContext("2d");
    if (!ctx) return;
    const cells = 16, cell = 288 / cells;
    const target = Number(data.payload?.target) || 10;
    const overlay = $("#snake-overlay");
    const startButton = $("#snake-start");
    const game = {
      snake: [{ x: 8, y: 8 }], dir: { x: 1, y: 0 }, next: { x: 1, y: 0 },
      apple: { x: 12, y: 8 }, score: 0, over: false,
    };
    S.snakeGame = game;
    let started = false;
    let timer = null;
    const scoreEl = $("#snake-score");
    const statusEl = $("#snake-status");
    const placeApple = () => {
      do {
        game.apple = {
          x: Math.floor(Math.random() * cells),
          y: Math.floor(Math.random() * cells),
        };
      } while (game.snake.some((part) => part.x === game.apple.x && part.y === game.apple.y));
    };
    const reset = () => {
      game.snake = [{ x: 8, y: 8 }];
      game.dir = { x: 1, y: 0 };
      game.next = { x: 1, y: 0 };
      game.score = 0;
      game.over = false;
      placeApple();
      if (scoreEl) scoreEl.textContent = "0";
      if (statusEl) statusEl.textContent = "Crashed — start again.";
    };
    const draw = () => {
      ctx.fillStyle = "#0b100c";
      ctx.fillRect(0, 0, 288, 288);
      ctx.strokeStyle = "#1c2a20";
      for (let i = 1; i < cells; i++) {
        ctx.beginPath(); ctx.moveTo(i * cell, 0); ctx.lineTo(i * cell, 288); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, i * cell); ctx.lineTo(288, i * cell); ctx.stroke();
      }
      ctx.fillStyle = "#ff5c5c";
      ctx.fillRect(game.apple.x * cell + 2, game.apple.y * cell + 2, cell - 4, cell - 4);
      ctx.fillStyle = "#67e8f9";
      game.snake.forEach((part) => ctx.fillRect(part.x * cell + 2, part.y * cell + 2, cell - 4, cell - 4));
    };
    const step = () => {
      if (!started || game.over) return;
      if (game.next.x !== -game.dir.x || game.next.y !== -game.dir.y) game.dir = game.next;
      const head = {
        x: (game.snake[0].x + game.dir.x + cells) % cells,
        y: (game.snake[0].y + game.dir.y + cells) % cells,
      };
      if (game.snake.some((part) => part.x === head.x && part.y === head.y)) {
        game.over = true;
        reset();
        draw();
        return;
      }
      game.snake.unshift(head);
      if (head.x === game.apple.x && head.y === game.apple.y) {
        game.score += 1;
        if (scoreEl) scoreEl.textContent = String(game.score);
        if (game.score >= target) {
          game.over = true;
          finishGame(String(target), statusEl, `${target} apples — checking…`);
          return;
        }
        placeApple();
      } else {
        game.snake.pop();
      }
      draw();
    };
    const turn = (direction) => {
      const map = {
        up: { x: 0, y: -1 }, down: { x: 0, y: 1 },
        left: { x: -1, y: 0 }, right: { x: 1, y: 0 },
      };
      const next = map[direction];
      if (next) game.next = next;
    };
    const startGame = () => {
      if (started) return;
      started = true;
      if (overlay) overlay.hidden = true;
      if (statusEl) statusEl.textContent = "Swipe the board, or use arrow keys / WASD.";
      if (!timer) timer = gameInterval(step, 220);
    };
    if (startButton) startButton.addEventListener("click", startGame);
    let startPoint = null;
    canvas.addEventListener("pointerdown", (event) => {
      startPoint = { x: event.clientX, y: event.clientY };
      try { canvas.setPointerCapture(event.pointerId); } catch (_err) { /* noop */ }
    });
    canvas.addEventListener("pointerup", (event) => {
      if (!startPoint) return;
      const dx = event.clientX - startPoint.x;
      const dy = event.clientY - startPoint.y;
      startPoint = null;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 18) return;
      turn(Math.abs(dx) > Math.abs(dy)
        ? (dx > 0 ? "right" : "left")
        : (dy > 0 ? "down" : "up"));
    });
    canvas.addEventListener("pointercancel", () => { startPoint = null; });
    canvas.addEventListener("contextmenu", (event) => event.preventDefault());
    document.addEventListener("keydown", (event) => {
      if (S.snakeGame !== game) return;
      const map = {
        ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
        w: "up", s: "down", a: "left", d: "right",
      };
      const direction = map[event.key];
      if (!direction) return;
      event.preventDefault();
      turn(direction);
    });
    placeApple();
    draw();
  }

  function bindWhac(data) {
    const grid = $("#whac-grid");
    if (!grid) return;
    const holes = $$("[data-whac]", grid);
    const scoreEl = $("#whac-score");
    const statusEl = $("#whac-status");
    const target = Number(data.payload?.target) || 10;
    let score = 0;
    let active = -1;
    const move = () => {
      holes.forEach((hole) => hole.classList.remove("mole"));
      active = Math.floor(Math.random() * holes.length);
      holes[active].classList.add("mole");
    };
    holes.forEach((hole, index) => {
      hole.addEventListener("click", () => {
        if (index !== active) return;
        score += 1;
        if (scoreEl) scoreEl.textContent = String(score);
        if (score >= target) {
          finishGame(String(target), statusEl, `${target} moles — checking…`);
          return;
        }
        move();
      });
    });
    move();
    gameInterval(move, 700);
  }

  function bindDino(data) {
    const canvas = $("#dino-canvas");
    const ctx = canvas?.getContext("2d");
    if (!ctx) return;
    const target = Number(data.payload?.target) || 15;
    const ground = 140;
    const width = 480;
    const accent = (
      getComputedStyle(document.documentElement).getPropertyValue("--accent").trim()
      || "#67e8f9"
    );
    const game = {
      dino: { x: 54, y: ground - 38, w: 30, h: 38, vy: 0, jumping: false },
      obstacles: [], score: 0, over: false, speed: 3.4,
      nextSpacing: 230 + Math.random() * 130,
    };
    let jumpHeld = false;
    let holdFrames = 0;
    let runTime = 0;
    let lastTs = 0;
    let frameId = null;
    const scoreEl = $("#dino-score");
    const statusEl = $("#dino-status");
    const spawnObstacle = (x) => {
      const h = 22 + Math.floor(Math.random() * 31);
      const w = 20 + Math.floor(Math.random() * 8);
      game.obstacles.push({
        x, y: ground - h, w, h, hit: false, passed: false,
      });
    };
    const jump = () => {
      if (S.dinoGame !== game || game.over) return;
      if (!game.dino.jumping) {
        game.dino.jumping = true;
        game.dino.vy = -8.4;
        jumpHeld = true;
        holdFrames = 0;
      }
    };
    const releaseJump = () => {
      if (S.dinoGame !== game) return;
      jumpHeld = false;
      if (game.dino.vy < -7.0) game.dino.vy = -7.0;
    };
    const drawDino = () => {
      const d = game.dino;
      const jumpHeight = Math.max(0, (ground - d.h) - d.y);
      // Ground shadow shrinks as the dino climbs.
      const shadowScale = Math.max(0.42, 1 - jumpHeight / 170);
      ctx.fillStyle = "rgba(0, 0, 0, 0.35)";
      ctx.beginPath();
      ctx.ellipse(d.x + d.w / 2, ground + 2, 18 * shadowScale, 4 * shadowScale, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.save();
      // Follow the parabolic trajectory: nose up while rising, nose down
      // while falling.
      const tilt = d.jumping ? Math.max(-0.28, Math.min(0.36, d.vy / 26)) : 0;
      ctx.translate(d.x + d.w / 2, d.y + d.h / 2);
      ctx.rotate(tilt);
      ctx.translate(-(d.x + d.w / 2), -(d.y + d.h / 2));
      ctx.fillStyle = accent;
      // Tail
      ctx.beginPath();
      ctx.moveTo(d.x + 4, d.y + 18);
      ctx.lineTo(d.x - 12, d.y + 9);
      ctx.lineTo(d.x - 10, d.y + 23);
      ctx.lineTo(d.x + 3, d.y + 29);
      ctx.closePath();
      ctx.fill();
      // Back spikes
      ctx.beginPath();
      ctx.moveTo(d.x + 4, d.y + 11);
      ctx.lineTo(d.x + 8, d.y + 5);
      ctx.lineTo(d.x + 11, d.y + 11);
      ctx.moveTo(d.x + 10, d.y + 9);
      ctx.lineTo(d.x + 14, d.y + 3);
      ctx.lineTo(d.x + 17, d.y + 8);
      ctx.closePath();
      ctx.fill();
      // Body and chest
      ctx.fillRect(d.x + 2, d.y + 13, 22, 18);
      ctx.fillRect(d.x + 6, d.y + 10, 16, 10);
      // Neck and head
      ctx.fillRect(d.x + 15, d.y + 3, 15, 14);
      ctx.fillRect(d.x + 24, d.y + 7, 10, 8);
      // Arm
      ctx.fillRect(d.x + 22, d.y + 21, 8, 3);
      // Legs: alternate while running, tuck while airborne.
      const stride = Math.floor(runTime / 115) % 2;
      if (d.jumping) {
        ctx.fillRect(d.x + 5, d.y + 30, 6, 4);
        ctx.fillRect(d.x + 16, d.y + 30, 6, 4);
      } else if (stride === 0) {
        ctx.fillRect(d.x + 5, d.y + 30, 6, 8);
        ctx.fillRect(d.x + 17, d.y + 30, 6, 6);
      } else {
        ctx.fillRect(d.x + 7, d.y + 30, 6, 6);
        ctx.fillRect(d.x + 15, d.y + 30, 6, 8);
      }
      // Face details
      ctx.fillStyle = "#0b100c";
      ctx.fillRect(d.x + 25, d.y + 5, 3, 3);
      ctx.fillRect(d.x + 29, d.y + 11, 5, 1);
      ctx.fillRect(d.x + 27, d.y + 3, 1, 2);
      ctx.restore();
    };
    const draw = () => {
      ctx.fillStyle = "#0b100c"; ctx.fillRect(0, 0, width, 170);
      ctx.fillStyle = "#1c2a20"; ctx.fillRect(0, ground, width, 2);
      game.obstacles.forEach((obstacle) => {
        ctx.fillStyle = obstacle.hit ? "#8a5a2b" : "#ff9f43";
        ctx.fillRect(obstacle.x, obstacle.y, obstacle.w, obstacle.h);
        if (obstacle.h > 34) {
          ctx.fillRect(obstacle.x - 5, obstacle.y + 9, 5, 6);
          ctx.fillRect(obstacle.x + obstacle.w, obstacle.y + 16, 5, 6);
        }
      });
      drawDino();
    };
    const update = (delta) => {
      if (game.over) return;
      const factor = Math.min(60, Math.max(0, delta)) / 30;
      runTime += delta;
      const gravity = (jumpHeld && game.dino.vy < 0 && holdFrames < 10) ? 0.30 : 0.72;
      if (jumpHeld) holdFrames += factor;
      game.dino.vy = Math.min(12, game.dino.vy + gravity * factor);
      game.dino.y += game.dino.vy * factor;
      if (game.dino.y >= ground - game.dino.h) {
        game.dino.y = ground - game.dino.h;
        game.dino.vy = 0;
        game.dino.jumping = false;
        jumpHeld = false;
        holdFrames = 0;
      }
      game.obstacles.forEach((obstacle) => { obstacle.x -= game.speed * factor; });
      game.obstacles.forEach((obstacle) => {
        if (game.over) return;
        const hit = obstacle.x < game.dino.x + game.dino.w
          && obstacle.x + obstacle.w > game.dino.x
          && obstacle.y < game.dino.y + game.dino.h
          && obstacle.y + obstacle.h > game.dino.y;
        if (hit && !obstacle.hit) {
          obstacle.hit = true;
          if (statusEl) statusEl.textContent = "Hit — no point for that obstacle.";
        }
        if (!obstacle.passed && obstacle.x + obstacle.w < game.dino.x) {
          obstacle.passed = true;
          if (!obstacle.hit) {
            game.score += 1;
            game.speed = Math.min(6.5, game.speed + 0.08);
            if (scoreEl) scoreEl.textContent = String(game.score);
            if (game.score >= target) {
              game.over = true;
              finishGame(String(target), statusEl, `${target} obstacles — checking…`);
              return;
            }
          }
        }
      });
      if (game.over) return;
      game.obstacles = game.obstacles.filter((obstacle) => obstacle.x + obstacle.w > -12);
      const last = game.obstacles[game.obstacles.length - 1];
      if (!last || last.x <= width - game.nextSpacing) {
        spawnObstacle(width);
        game.nextSpacing = 220 + Math.random() * 150;
      }
    };
    const loop = (ts) => {
      if (frameId != null) {
        S.gameFrames.delete(frameId);
        frameId = null;
      }
      if (S.dinoGame !== game || game.over) return;
      if (!lastTs) lastTs = ts;
      const delta = Math.max(0, ts - lastTs);
      lastTs = ts;
      update(delta);
      draw();
      if (!game.over && S.dinoGame === game) {
        frameId = requestAnimationFrame(loop);
        S.gameFrames.add(frameId);
      }
    };
    S.dinoGame = game;
    spawnObstacle(width);
    const onPointerDown = (event) => {
      event.preventDefault();
      jump();
    };
    canvas.addEventListener("pointerdown", onPointerDown, { passive: false });
    window.addEventListener("pointerup", releaseJump);
    window.addEventListener("pointercancel", releaseJump);
    canvas.addEventListener("contextmenu", (event) => event.preventDefault());
    document.addEventListener("keydown", (event) => {
      if (S.dinoGame !== game) return;
      if (event.key === " " || event.key === "ArrowUp") {
        event.preventDefault();
        if (!event.repeat) jump();
      }
    });
    document.addEventListener("keyup", (event) => {
      if (S.dinoGame !== game) return;
      if (event.key === " " || event.key === "ArrowUp") releaseJump();
    });
    draw();
    frameId = requestAnimationFrame(loop);
    S.gameFrames.add(frameId);
  }

  function bind2048(boardEl, data) {
    const target = Number(data?.payload?.target) || 128;
    const spawn = () => {
      const game = S.game2048;
      if (!game) return false;
      const empty = game.board
        .map((value, index) => value === 0 ? index : -1)
        .filter((index) => index >= 0);
      if (!empty.length) return false;
      game.board[empty[Math.floor(Math.random() * empty.length)]] =
        Math.random() < 0.9 ? 2 : 4;
      return true;
    };
    const hasMoves = () => {
      const board = S.game2048.board;
      if (board.some((value) => value === 0)) return true;
      for (let row = 0; row < 4; row++) {
        for (let col = 0; col < 4; col++) {
          const index = row * 4 + col;
          if (col < 3 && board[index] === board[index + 1]) return true;
          if (row < 3 && board[index] === board[index + 4]) return true;
        }
      }
      return false;
    };
    const render = () => {
      const game = S.game2048;
      boardEl.innerHTML = game.board.map((value) => {
        const shown = value ? String(value) : "";
        return `<div class="g2048-cell tile-${value || 0}" role="gridcell">${shown}</div>`;
      }).join("");
      const score = $("#g2048-score");
      if (score) score.textContent = String(game.score);
      const status = $("#g2048-status");
      if (status) {
        status.textContent = game.won
          ? `${target} reached — checking…`
          : game.over ? "No moves left — restart." : "Use arrow keys or swipe.";
      }
    };
    const start = () => {
      S.game2048 = {
        board: Array(16).fill(0), score: 0, won: false, over: false, move,
      };
      spawn();
      spawn();
      render();
    };
    const slide = (line) => {
      const values = line.filter((value) => value);
      const out = [];
      let gained = 0;
      for (let i = 0; i < values.length; i++) {
        if (i + 1 < values.length && values[i] === values[i + 1]) {
          const merged = values[i] * 2;
          out.push(merged);
          gained += merged;
          i += 1;
        } else {
          out.push(values[i]);
        }
      }
      while (out.length < 4) out.push(0);
      return { out, gained };
    };
    const move = (direction) => {
      const game = S.game2048;
      if (!game || game.won || game.over) return;
      const before = game.board.join(",");
      let gained = 0;
      for (let index = 0; index < 4; index++) {
        let positions;
        if (direction === "left") positions = [0, 1, 2, 3].map((c) => index * 4 + c);
        else if (direction === "right") positions = [3, 2, 1, 0].map((c) => index * 4 + c);
        else if (direction === "up") positions = [0, 1, 2, 3].map((r) => r * 4 + index);
        else positions = [3, 2, 1, 0].map((r) => r * 4 + index);
        const result = slide(positions.map((pos) => game.board[pos]));
        gained += result.gained;
        positions.forEach((pos, offset) => { game.board[pos] = result.out[offset]; });
      }
      if (game.board.join(",") === before) return;
      game.score += gained;
      spawn();
      if (game.board.some((value) => value >= target)) {
        game.won = true;
        render();
        const input = $("#answer");
        if (input) input.value = String(target);
        setTimeout(() => $("#answer-form")?.requestSubmit(), 450);
        return;
      }
      if (!hasMoves()) game.over = true;
      render();
    };
    start();
    const restart = $("#g2048-restart");
    if (restart) restart.addEventListener("click", start);
    let startPoint = null;
    boardEl.addEventListener("pointerdown", (event) => {
      startPoint = { x: event.clientX, y: event.clientY };
      try { boardEl.setPointerCapture(event.pointerId); } catch (_err) { /* noop */ }
    });
    boardEl.addEventListener("pointerup", (event) => {
      if (!startPoint) return;
      const dx = event.clientX - startPoint.x;
      const dy = event.clientY - startPoint.y;
      startPoint = null;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 24) return;
      move(Math.abs(dx) > Math.abs(dy)
        ? (dx > 0 ? "right" : "left")
        : (dy > 0 ? "down" : "up"));
    });
    boardEl.addEventListener("pointercancel", () => { startPoint = null; });
    boardEl.addEventListener("contextmenu", (event) => event.preventDefault());
  }

  // ------------------------------------------------------------ minigames
  function bindSimon(data) {
    const sequence = Array.isArray(data.payload?.sequence)
      ? data.payload.sequence.map(Number) : [];
    const pads = $$("[data-simon-pad]");
    const statusEl = $("#simon-status");
    const input = $("#answer");
    let showing = true;
    let tapped = [];
    const playSequence = () => {
      showing = true;
      tapped = [];
      if (input) input.value = "";
      pads.forEach((pad) => {
        pad.disabled = true;
        pad.classList.remove("lit");
      });
      if (statusEl) statusEl.textContent = "Watch the sequence…";
      const step = (index) => {
        if (index >= sequence.length) {
          showing = false;
          pads.forEach((pad) => { pad.disabled = false; });
          if (statusEl) statusEl.textContent = "Your turn — tap the sequence.";
          return;
        }
        const pad = pads[sequence[index]];
        if (pad) {
          pad.classList.add("lit");
          gameTimeout(() => pad.classList.remove("lit"), 330);
        }
        gameTimeout(() => step(index + 1), 540);
      };
      gameTimeout(() => step(0), 420);
    };
    pads.forEach((pad) => {
      pad.addEventListener("click", () => {
        if (showing) return;
        const value = Number(pad.dataset.simonPad);
        pad.classList.add("lit");
        gameTimeout(() => pad.classList.remove("lit"), 160);
        tapped.push(value);
        const position = tapped.length - 1;
        if (tapped[position] !== sequence[position]) {
          showing = true;
          if (statusEl) statusEl.textContent = "Not quite — watch again.";
          gameTimeout(playSequence, 550);
          return;
        }
        if (tapped.length === sequence.length) {
          showing = true;
          pads.forEach((item) => { item.disabled = true; });
          if (input) input.value = JSON.stringify(tapped);
          if (statusEl) statusEl.textContent = "Sequence complete — checking…";
          gameTimeout(() => $("#answer-form")?.requestSubmit(), 350);
        }
      });
    });
    playSequence();
  }

  function bindTileflip(data) {
    const cards = Array.isArray(data.payload?.cards) ? data.payload.cards : [];
    const pairs = Number(data.payload?.pairs) || 8;
    const grid = $("#tileflip-grid");
    const statusEl = $("#tileflip-status");
    const scoreEl = $("#tileflip-score");
    const input = $("#answer");
    let flipped = [];
    let matched = new Set();
    let locked = false;
    let score = 0;
    const renderCard = (index) => {
      const button = grid.querySelector(`[data-tileflip="${index}"]`);
      if (!button) return;
      const face = button.querySelector(".tileflip-face");
      const show = matched.has(index) || flipped.includes(index);
      button.classList.toggle("flipped", show);
      button.classList.toggle("matched", matched.has(index));
      button.classList.toggle(
        "selected", flipped.length === 1 && flipped[0] === index && !matched.has(index)
      );
      if (face) face.textContent = show ? (cards[index] || "") : "?";
    };
    grid.addEventListener("click", (event) => {
      const button = event.target.closest("[data-tileflip]");
      if (!button || locked) return;
      const index = Number(button.dataset.tileflip);
      if (matched.has(index)) return;
      if (flipped.includes(index)) {
        button.classList.remove("pulse");
        void button.offsetWidth;
        button.classList.add("pulse");
        gameTimeout(() => button.classList.remove("pulse"), 240);
        return;
      }
      flipped.push(index);
      flipped.forEach(renderCard);
      if (flipped.length < 2) return;
      const [first, second] = flipped;
      if (cards[first] === cards[second]) {
        matched.add(first);
        matched.add(second);
        flipped = [];
        score += 1;
        if (scoreEl) scoreEl.textContent = String(score);
        renderCard(first);
        renderCard(second);
        if (score >= pairs) {
          locked = true;
          if (input) input.value = String(pairs);
          if (statusEl) statusEl.textContent = "All pairs matched — checking…";
          gameTimeout(() => $("#answer-form")?.requestSubmit(), 350);
        }
      } else {
        locked = true;
        gameTimeout(() => {
          flipped.forEach(renderCard);
          flipped = [];
          locked = false;
        }, 650);
      }
    });
  }

  function bindStroop(data) {
    const trials = Array.isArray(data.payload?.trials) ? data.payload.trials : [];
    const needed = Number(data.payload?.streak) || trials.length;
    const wordEl = $("#stroop-word");
    const optionsEl = $("#stroop-options");
    const statusEl = $("#stroop-status");
    const streakEl = $("#stroop-streak");
    const input = $("#answer");
    let order = trials.map((_, index) => index);
    let position = 0;
    let streak = 0;
    let choices = {};
    const shuffle = () => {
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
    };
    const renderTrial = () => {
      const trial = trials[order[position]];
      if (!trial) return;
      if (wordEl) {
        wordEl.textContent = colorLabel(trial.word).toUpperCase();
        wordEl.style.color = colorHex(trial.ink);
      }
      if (optionsEl) {
        optionsEl.innerHTML = (trial.options || []).map((key) =>
          `<button class="color-option stroop-option" type="button" data-stroop-choice="${esc(key)}">
            <span class="swatch color-${esc(key)}"></span><span>${esc(colorLabel(key))}</span>
          </button>`
        ).join("");
      }
    };
    const reset = () => {
      streak = 0;
      position = 0;
      choices = {};
      if (streakEl) streakEl.textContent = "0";
      shuffle();
      renderTrial();
    };
    optionsEl.addEventListener("click", (event) => {
      const button = event.target.closest("[data-stroop-choice]");
      if (!button) return;
      const trial = trials[order[position]];
      if (!trial) return;
      const choice = button.dataset.stroopChoice;
      if (choice !== trial.ink) {
        if (statusEl) statusEl.textContent = "Streak reset — start again.";
        reset();
        return;
      }
      choices[trial.id] = choice;
      streak += 1;
      position += 1;
      if (streakEl) streakEl.textContent = String(streak);
      if (streak >= needed && position >= trials.length) {
        if (input) input.value = JSON.stringify(choices);
        if (statusEl) statusEl.textContent = "Colour test passed — checking…";
        gameTimeout(() => $("#answer-form")?.requestSubmit(), 350);
        return;
      }
      if (position >= trials.length) position = 0;
      renderTrial();
    });
    if (trials.length) renderTrial();
  }

  function bindSchulte(data) {
    const grid = $("#schulte-grid");
    const statusEl = $("#schulte-status");
    const nextEl = $("#schulte-next");
    const input = $("#answer");
    const numbers = Array.isArray(data.payload?.numbers) ? data.payload.numbers : [];
    const total = numbers.length;
    let next = 1;
    let tapped = [];
    const reset = () => {
      next = 1;
      tapped = [];
      if (nextEl) nextEl.textContent = "1";
      grid.querySelectorAll(".schulte-cell").forEach((cell) => cell.classList.remove("done"));
    };
    grid.addEventListener("click", (event) => {
      const button = event.target.closest("[data-schulte]");
      if (!button) return;
      const value = Number(button.dataset.schulte);
      if (value !== next) {
        reset();
        if (statusEl) statusEl.textContent = "Start again at 1.";
        return;
      }
      button.classList.add("done");
      tapped.push(Number(button.dataset.index));
      next += 1;
      if (next > total) {
        if (input) input.value = JSON.stringify(tapped);
        if (statusEl) statusEl.textContent = "Numbers done — checking…";
        gameTimeout(() => $("#answer-form")?.requestSubmit(), 320);
        return;
      }
      if (nextEl) nextEl.textContent = String(next);
      if (statusEl) statusEl.textContent = `Next: ${next}`;
    });
  }

  function bindLightsout(data) {
    const size = Number(data.payload?.size) || 4;
    const grid = $("#lights-grid");
    const statusEl = $("#lights-status");
    const countEl = $("#lights-count");
    const input = $("#answer");
    const board = Array.isArray(data.payload?.board)
      ? data.payload.board.map(Number) : new Array(size * size).fill(0);
    const moves = [];
    const render = () => {
      grid.querySelectorAll("[data-light]").forEach((cell) => {
        const index = Number(cell.dataset.light);
        const on = Boolean(board[index]);
        cell.classList.toggle("on", on);
        cell.setAttribute("aria-pressed", on ? "true" : "false");
      });
      if (countEl) countEl.textContent = String(board.reduce((a, b) => a + b, 0));
    };
    grid.addEventListener("click", (event) => {
      const button = event.target.closest("[data-light]");
      if (!button) return;
      const cell = Number(button.dataset.light);
      if (!board[cell]) return;
      board[cell] = 0;
      moves.push(cell);
      render();
      if (board.every((value) => !value)) {
        if (input) input.value = JSON.stringify(moves);
        if (statusEl) statusEl.textContent = "All off — checking…";
        gameTimeout(() => $("#answer-form")?.requestSubmit(), 320);
      }
    });
    render();
  }

  function bindMinisudoku(data) {
    const puzzle = Array.isArray(data.payload?.puzzle) ? data.payload.puzzle : [];
    const grid = $("#sudoku-grid");
    const pad = $("#sudoku-pad");
    const clear = $("#sudoku-clear");
    const statusEl = $("#sudoku-status");
    const input = $("#answer");
    const values = puzzle.map(Number);
    let selected = null;
    const updateInput = () => {
      if (input) input.value = JSON.stringify(values);
    };
    const render = () => {
      grid.querySelectorAll("[data-sudoku-cell]").forEach((cell) => {
        const index = Number(cell.dataset.sudokuCell);
        const fixed = Boolean(puzzle[index]);
        cell.textContent = values[index] ? String(values[index]) : "";
        cell.classList.toggle("selected", selected === index);
        cell.classList.toggle("fixed", fixed);
      });
    };
    grid.addEventListener("click", (event) => {
      const cell = event.target.closest("[data-sudoku-cell]");
      if (!cell || cell.disabled) return;
      selected = Number(cell.dataset.sudokuCell);
      render();
      if (statusEl) statusEl.textContent = "Pick a number from 1 to 4.";
    });
    pad.addEventListener("click", (event) => {
      const key = event.target.closest("[data-sudoku-digit]");
      if (!key) return;
      if (selected === null || puzzle[selected]) {
        if (statusEl) statusEl.textContent = "Select a blank cell.";
        return;
      }
      values[selected] = Number(key.dataset.sudokuDigit);
      updateInput();
      const nextBlank = puzzle.findIndex((fixed, index) => !fixed && !values[index]);
      if (nextBlank >= 0) selected = nextBlank;
      render();
      if (statusEl) {
        statusEl.textContent = values.every((value) => value) && values.every((value, index) => puzzle[index] || value)
          ? "Ready to check." : "Pick a number from 1 to 4.";
      }
    });
    if (clear) {
      clear.addEventListener("click", () => {
        if (selected === null || puzzle[selected]) return;
        values[selected] = 0;
        updateInput();
        render();
      });
    }
    updateInput();
    render();
  }

  function bindSlidepuzzle(data) {
    const size = Number(data.payload?.size) || 3;
    const grid = $("#slide-grid");
    const statusEl = $("#slide-status");
    const movesEl = $("#slide-moves");
    const input = $("#answer");
    let board = Array.isArray(data.payload?.board)
      ? data.payload.board.map(Number) : [1, 2, 3, 4, 5, 6, 7, 8, 0];
    let moves = 0;
    let locked = false;
    const solved = Array.from({ length: size * size }, (_, i) =>
      i === size * size - 1 ? 0 : i + 1);
    const render = () => {
      grid.innerHTML = board.map((value, index) =>
        `<button class="slide-tile${value ? "" : " blank"}" type="button" data-slide-pos="${index}" aria-label="${value ? `Tile ${value}` : "Empty space"}">${value || ""}</button>`
      ).join("");
      if (movesEl) movesEl.textContent = String(moves);
    };
    grid.addEventListener("click", (event) => {
      if (locked) return;
      const button = event.target.closest("[data-slide-pos]");
      if (!button) return;
      const index = Number(button.dataset.slidePos);
      const blank = board.indexOf(0);
      const row = Math.floor(index / size);
      const col = index % size;
      const blankRow = Math.floor(blank / size);
      const blankCol = blank % size;
      const adjacent = Math.abs(row - blankRow) + Math.abs(col - blankCol) === 1;
      if (!adjacent || index === blank) return;
      [board[index], board[blank]] = [board[blank], board[index]];
      moves += 1;
      render();
      if (board.every((value, position) => value === solved[position])) {
        locked = true;
        if (input) input.value = JSON.stringify(board);
        if (statusEl) statusEl.textContent = "Solved — checking…";
        gameTimeout(() => $("#answer-form")?.requestSubmit(), 350);
      }
    });
  }

  function bindBreakout(data) {
    const canvas = $("#breakout-canvas");
    const ctx = canvas?.getContext("2d");
    if (!ctx) return;
    const payload = data.payload || {};
    const cols = Number(payload.cols) || 4;
    const rows = Number(payload.rows) || 4;
    const target = Number(payload.target) || cols * rows;
    const W = canvas.width, H = canvas.height;
    const overlay = $("#breakout-overlay");
    const startButton = $("#breakout-start");
    const scoreEl = $("#breakout-score");
    const statusEl = $("#breakout-status");
    const input = $("#answer");
    const paddle = { x: W / 2, y: H - 28, w: 88, h: 12 };
    const ball = { x: W / 2, y: H - 70, r: 6, dx: 2.5, dy: -3.2 };
    const bricks = [];
    const margin = 16, gap = 5, top = 36;
    const brickW = (W - margin * 2 - gap * (cols - 1)) / cols;
    const brickH = 15;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        bricks.push({
          x: margin + col * (brickW + gap),
          y: top + row * (brickH + gap),
          w: brickW, h: brickH, alive: true,
          hue: 70 + row * 22,
        });
      }
    }
    let score = 0;
    let started = false;
    let locked = false;
    let dragging = false;
    let timer = null;
    const setPaddle = (clientX) => {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width) return;
      const x = ((clientX - rect.left) / rect.width) * W;
      paddle.x = Math.max(paddle.w / 2, Math.min(W - paddle.w / 2, x));
    };
    canvas.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      dragging = true;
      setPaddle(event.clientX);
      try { canvas.setPointerCapture(event.pointerId); } catch (_err) { /* noop */ }
    });
    canvas.addEventListener("pointermove", (event) => {
      if (dragging) setPaddle(event.clientX);
    });
    const stopDrag = () => { dragging = false; };
    canvas.addEventListener("pointerup", stopDrag);
    canvas.addEventListener("pointercancel", stopDrag);
    canvas.addEventListener("contextmenu", (event) => event.preventDefault());
    const resetBall = () => {
      ball.x = paddle.x;
      ball.y = paddle.y - 26;
      ball.dx = (Math.random() < 0.5 ? -1 : 1) * (2.1 + Math.random() * 0.7);
      ball.dy = -3.2;
    };
    const draw = () => {
      ctx.fillStyle = "#0b100c";
      ctx.fillRect(0, 0, W, H);
      bricks.forEach((brick) => {
        if (!brick.alive) return;
        ctx.fillStyle = `hsl(${brick.hue} 78% 58%)`;
        ctx.fillRect(brick.x, brick.y, brick.w, brick.h);
      });
      ctx.fillStyle = "#c8ff5e";
      ctx.fillRect(paddle.x - paddle.w / 2, paddle.y, paddle.w, paddle.h);
      ctx.fillStyle = "#e9f0ea";
      ctx.beginPath();
      ctx.arc(ball.x, ball.y, ball.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#67e8f9";
      ctx.fillRect(0, H - 8, W, 8);
    };
    const step = () => {
      if (!started || locked) return;
      ball.x += ball.dx;
      ball.y += ball.dy;
      if (ball.x - ball.r < 0) { ball.x = ball.r; ball.dx = Math.abs(ball.dx); }
      if (ball.x + ball.r > W) { ball.x = W - ball.r; ball.dx = -Math.abs(ball.dx); }
      if (ball.y - ball.r < 0) { ball.y = ball.r; ball.dy = Math.abs(ball.dy); }
      if (ball.dy > 0
        && ball.y + ball.r >= paddle.y
        && ball.y - ball.r <= paddle.y + paddle.h
        && ball.x >= paddle.x - paddle.w / 2 - ball.r
        && ball.x <= paddle.x + paddle.w / 2 + ball.r) {
        ball.y = paddle.y - ball.r;
        const hit = Math.max(-1, Math.min(1, (ball.x - paddle.x) / (paddle.w / 2)));
        const angle = hit * 1.05;
        const speed = 3.6;
        ball.dx = speed * Math.sin(angle);
        ball.dy = -speed * Math.cos(angle);
      }
      for (const brick of bricks) {
        if (!brick.alive) continue;
        if (ball.x + ball.r > brick.x && ball.x - ball.r < brick.x + brick.w
          && ball.y + ball.r > brick.y && ball.y - ball.r < brick.y + brick.h) {
          brick.alive = false;
          score += 1;
          if (scoreEl) scoreEl.textContent = String(score);
          if (ball.x < brick.x || ball.x > brick.x + brick.w) ball.dx = -ball.dx;
          else ball.dy = -ball.dy;
          break;
        }
      }
      if (score >= target) {
        locked = true;
        started = false;
        stopChallengeTimers();
        if (input) input.value = String(target);
        if (statusEl) statusEl.textContent = "All bricks cleared — checking…";
        setTimeout(() => $("#answer-form")?.requestSubmit(), 320);
        return;
      }
      if (ball.y - ball.r > H) resetBall();
      draw();
    };
    const startGame = () => {
      if (started || locked) return;
      started = true;
      if (overlay) overlay.hidden = true;
      if (statusEl) statusEl.textContent = "Drag the paddle.";
      if (!timer) timer = gameInterval(step, 16);
    };
    if (startButton) startButton.addEventListener("click", startGame);
    draw();
  }

  function bindFlappy(data) {
    const canvas = $("#flappy-canvas");
    const ctx = canvas?.getContext("2d");
    if (!ctx) return;
    const payload = data.payload || {};
    const target = Number(payload.target) || 10;
    const W = canvas.width, H = canvas.height;
    const overlay = $("#flappy-overlay");
    const startButton = $("#flappy-start");
    const scoreEl = $("#flappy-score");
    const statusEl = $("#flappy-status");
    const input = $("#answer");
    const ground = H - 26;
    const gapH = 136;
    const pipeW = 54;
    const spacing = 205;
    const game = {
      bird: { x: 78, y: H / 2, r: 13, vy: 0 },
      pipes: [], score: 0, speed: 2.5, state: "ready",
    };
    let frameId = null;
    let lastTs = 0;
    const newPipe = (x) => ({
      x,
      gapY: 74 + Math.random() * (ground - 148 - 40),
      scored: false,
    });
    const resetRun = () => {
      game.bird.y = H / 2;
      game.bird.vy = 0;
      game.score = 0;
      game.speed = 2.5;
      game.pipes = [newPipe(W + 30)];
      if (scoreEl) scoreEl.textContent = "0";
    };
    const flap = () => {
      if (S.flappyGame !== game || game.state !== "running") return;
      game.bird.vy = -5.1;
    };
    const draw = () => {
      ctx.fillStyle = "#0b100c";
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "#1d281f";
      ctx.fillRect(0, ground, W, H - ground);
      game.pipes.forEach((pipe) => {
        const top = pipe.gapY - gapH / 2;
        const bottom = pipe.gapY + gapH / 2;
        ctx.fillStyle = "#4ade80";
        ctx.fillRect(pipe.x, 0, pipeW, top);
        ctx.fillRect(pipe.x, bottom, pipeW, ground - bottom);
      });
      const bird = game.bird;
      ctx.save();
      ctx.translate(bird.x, bird.y);
      ctx.rotate(Math.max(-0.45, Math.min(0.55, bird.vy / 12)));
      // Tail feathers
      ctx.fillStyle = "#f59e0b";
      ctx.beginPath();
      ctx.moveTo(-11, 0);
      ctx.lineTo(-21, -6);
      ctx.lineTo(-19, 5);
      ctx.closePath();
      ctx.fill();
      // Body
      ctx.fillStyle = "#ffe066";
      ctx.beginPath();
      ctx.ellipse(0, 0, 15, 12, 0, 0, Math.PI * 2);
      ctx.fill();
      // Belly
      ctx.fillStyle = "#fff3b0";
      ctx.beginPath();
      ctx.ellipse(1, 4, 10, 6, 0, 0, Math.PI * 2);
      ctx.fill();
      // Wing
      ctx.fillStyle = "#ff9f43";
      ctx.beginPath();
      ctx.ellipse(-3, 1, 8, 5, bird.vy < 0 ? -0.4 : 0.25, 0, Math.PI * 2);
      ctx.fill();
      // Beak
      ctx.fillStyle = "#ff7a45";
      ctx.beginPath();
      ctx.moveTo(13, -2);
      ctx.lineTo(24, 2);
      ctx.lineTo(13, 6);
      ctx.closePath();
      ctx.fill();
      // Eye
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(7, -4, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#0b100c";
      ctx.beginPath();
      ctx.arc(8, -4, 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };
    const stopFrame = () => {
      if (frameId != null) {
        cancelAnimationFrame(frameId);
        S.gameFrames.delete(frameId);
        frameId = null;
      }
    };
    const die = () => {
      if (game.state !== "running") return;
      game.state = "dead";
      stopFrame();
      if (statusEl) statusEl.textContent = "Crashed — tap Restart.";
      if (startButton) {
        startButton.textContent = window.UNZZZ_I18N?.t("Restart") || "Restart";
      }
      if (overlay) overlay.hidden = false;
    };
    const update = (delta) => {
      if (game.state !== "running") return;
      const factor = Math.min(50, Math.max(0, delta)) / 16.6667;
      const bird = game.bird;
      bird.vy += 0.26 * factor;
      bird.vy = Math.min(5.4, bird.vy);
      bird.y += bird.vy * factor;
      const speed = game.speed + Math.min(0.9, game.score * 0.045);
      game.pipes.forEach((pipe) => { pipe.x -= speed * factor; });
      const hitPipe = game.pipes.some((pipe) => {
        const top = pipe.gapY - gapH / 2;
        const bottom = pipe.gapY + gapH / 2;
        return bird.x + bird.r > pipe.x && bird.x - bird.r < pipe.x + pipeW
          && (bird.y - bird.r < top || bird.y + bird.r > bottom);
      });
      if (hitPipe || bird.y - bird.r < 0 || bird.y + bird.r > ground) {
        die();
        return;
      }
      for (const pipe of game.pipes) {
        if (!pipe.scored && pipe.x + pipeW < bird.x - bird.r) {
          pipe.scored = true;
          game.score += 1;
          if (scoreEl) scoreEl.textContent = String(game.score);
          if (game.score >= target) {
            game.state = "finished";
            stopFrame();
            if (input) input.value = String(target);
            if (statusEl) statusEl.textContent = "Gaps cleared — checking…";
            setTimeout(() => $("#answer-form")?.requestSubmit(), 320);
            return;
          }
        }
      }
      game.pipes = game.pipes.filter((pipe) => pipe.x + pipeW > -12);
      const last = game.pipes[game.pipes.length - 1];
      if (!last || last.x <= W - spacing) game.pipes.push(newPipe(W));
    };
    const loop = (ts) => {
      if (frameId != null) {
        S.gameFrames.delete(frameId);
        frameId = null;
      }
      if (S.flappyGame !== game || game.state !== "running") return;
      if (!lastTs) lastTs = ts;
      const delta = Math.max(0, ts - lastTs);
      lastTs = ts;
      update(delta);
      draw();
      if (game.state === "running" && S.flappyGame === game) {
        frameId = requestAnimationFrame(loop);
        S.gameFrames.add(frameId);
      }
    };
    const startRun = () => {
      if (game.state === "running") return;
      stopFrame();
      resetRun();
      game.state = "running";
      lastTs = 0;
      if (overlay) overlay.hidden = true;
      if (statusEl) statusEl.textContent = "Tap to fly.";
      draw();
      frameId = requestAnimationFrame(loop);
      S.gameFrames.add(frameId);
    };
    S.flappyGame = game;
    resetRun();
    if (startButton) startButton.addEventListener("click", startRun);
    canvas.addEventListener("pointerdown", (event) => {
      if (event.cancelable) event.preventDefault();
      flap();
    }, { passive: false });
    canvas.addEventListener("contextmenu", (event) => event.preventDefault());
    document.addEventListener("keydown", (event) => {
      if (S.flappyGame !== game) return;
      if (event.key === " " || event.key === "ArrowUp") {
        event.preventDefault();
        flap();
      }
    });
    draw();
  }

  function bindSortbars(data) {
    const payload = data.payload || {};
    const mode = payload.mode === "shade" ? "shade" : "height";
    const host = $("#sortbars");
    const statusEl = $("#sortbars-status");
    const input = $("#answer");
    const items = Array.isArray(payload.items) ? payload.items.map(Number) : [];
    const ranked = items.slice().sort((a, b) => a - b);
    let selected = null;
    const updateInput = () => {
      if (input) input.value = JSON.stringify(items);
    };
    const render = () => {
      host.innerHTML = items.map((value, index) => {
        const rank = Math.max(0, ranked.indexOf(value));
        return `<button class="sortbar mode-${mode} sortbar-rank-${rank}${selected === index ? " selected" : ""}" type="button" data-sort-index="${index}" aria-label="Bar ${index + 1}"></button>`;
      }).join("");
    };
    host.addEventListener("click", (event) => {
      const button = event.target.closest("[data-sort-index]");
      if (!button) return;
      const index = Number(button.dataset.sortIndex);
      if (selected === null) {
        selected = index;
      } else if (selected === index) {
        selected = null;
      } else {
        [items[selected], items[index]] = [items[index], items[selected]];
        selected = null;
        updateInput();
      }
      render();
      if (statusEl) statusEl.textContent = selected === null
        ? "Tap two bars to swap them." : "Tap another bar to swap.";
    });
    updateInput();
    render();
  }

  function bindRhythm(data) {
    const beats = Array.isArray(data.payload?.beats)
      ? data.payload.beats.map(Number) : [];
    const windowMs = Number(data.payload?.window_ms) || 240;
    const pulse = $("#rhythm-pulse");
    const pad = $("#rhythm-pad");
    const retry = $("#rhythm-retry");
    const statusEl = $("#rhythm-status");
    const input = $("#answer");
    let tapActive = false;
    let startTime = 0;
    let times = [];
    const flashPulse = () => {
      if (!pulse) return;
      pulse.classList.add("active");
      gameTimeout(() => pulse.classList.remove("active"), 160);
    };
    const evaluate = () => {
      if (!tapActive) return;
      tapActive = false;
      if (pad) pad.disabled = true;
      if (times.every((value) => value !== null)) {
        if (input) input.value = JSON.stringify(times.map((value) => Math.round(value)));
        if (statusEl) statusEl.textContent = "Beat matched — checking…";
        gameTimeout(() => $("#answer-form")?.requestSubmit(), 320);
      } else if (statusEl) {
        statusEl.textContent = "Missed a beat — try again.";
        if (retry) retry.hidden = false;
      }
    };
    const startTap = () => {
      times = beats.map(() => null);
      startTime = performance.now();
      tapActive = true;
      if (pad) pad.disabled = false;
      if (statusEl) statusEl.textContent = "Tap the beat!";
      const last = beats.length ? beats[beats.length - 1] : 0;
      gameTimeout(evaluate, last + windowMs + 170);
    };
    const startWatch = () => {
      tapActive = false;
      if (pad) {
        pad.disabled = true;
        pad.classList.remove("active");
      }
      if (retry) retry.hidden = true;
      if (input) input.value = "";
      if (statusEl) statusEl.textContent = "Watch the beat…";
      beats.forEach((beat) => gameTimeout(flashPulse, beat));
      const last = beats.length ? beats[beats.length - 1] : 0;
      gameTimeout(startTap, last + 650);
    };
    if (pad) {
      pad.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        if (!tapActive) return;
        const elapsed = performance.now() - startTime;
        let best = -1;
        let bestDiff = Infinity;
        beats.forEach((beat, index) => {
          if (times[index] !== null) return;
          const diff = Math.abs(elapsed - beat);
          if (diff <= windowMs && diff < bestDiff) {
            best = index;
            bestDiff = diff;
          }
        });
        if (best < 0) return;
        times[best] = elapsed;
        pad.classList.add("active");
        gameTimeout(() => pad.classList.remove("active"), 120);
        if (statusEl) {
          statusEl.textContent = `Beat ${times.filter((value) => value !== null).length} / ${beats.length}`;
        }
      });
      pad.addEventListener("contextmenu", (event) => event.preventDefault());
    }
    if (retry) retry.addEventListener("click", startWatch);
    startWatch();
  }

  function bindSliders(data) {
    const payload = data.payload || {};
    const target = payload.target || { r: 128, g: 128, b: 128 };
    const targetEl = $("#slider-target");
    const previewEl = $("#slider-preview");
    const input = $("#answer");
    const sliders = [$("#slider-r"), $("#slider-g"), $("#slider-b")];
    if (targetEl) {
      targetEl.style.background = `rgb(${target.r}, ${target.g}, ${target.b})`;
    }
    const update = () => {
      const values = sliders.map((slider) => Number(slider?.value ?? 128));
      if (previewEl) {
        previewEl.style.background = `rgb(${values[0]}, ${values[1]}, ${values[2]})`;
      }
      if (input) input.value = JSON.stringify(values);
    };
    sliders.forEach((slider) => {
      if (slider) slider.addEventListener("input", update);
    });
    update();
  }

  document.addEventListener("keydown", (event) => {
    const game = S.game2048;
    if (!game || !S.data || S.data.challenge_type !== "game2048" || S.data.answered) return;
    const map = {
      ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down",
      a: "left", d: "right", w: "up", s: "down",
    };
    const direction = map[event.key];
    if (!direction) return;
    event.preventDefault();
    game.move(direction);
  });

  const holdActive = () => document.body.classList.contains("hold-active");
  for (const name of ["copy", "cut", "contextmenu", "selectstart"]) {
    document.addEventListener(name, (event) => {
      const inAnswer = event.target.closest && event.target.closest("#answer-area");
      if (holdActive() || inAnswer) {
        event.preventDefault();
      }
    });
  }
  document.addEventListener("paste", (event) => {
    const inAnswer = event.target.closest && event.target.closest("#answer-area");
    if (holdActive() || inAnswer) {
      event.preventDefault();
      const feedback = $("#feedback");
      if (feedback) {
        feedback.textContent = holdActive()
          ? "Copy and paste are disabled for this challenge."
          : "Paste is disabled for typing tests.";
        feedback.className = "feedback bad";
      }
    }
  });

  document.addEventListener("click", (event) => {
    const choice = event.target.closest("[data-choice]");
    if (choice) {
      S.selection.choice = choice.dataset.choice;
      $$(".choice-option").forEach((el) => {
        const on = el === choice;
        el.classList.toggle("selected", on);
        el.setAttribute("aria-pressed", on ? "true" : "false");
      });
      return;
    }
    const color = event.target.closest("[data-color]");
    if (color) {
      S.selection.color = color.dataset.color;
      $$(".color-option").forEach((el) => {
        const on = el === color;
        el.classList.toggle("selected", on);
        el.setAttribute("aria-pressed", on ? "true" : "false");
      });
      return;
    }
    const cell = event.target.closest("[data-cell]");
    if (cell) {
      const index = Number(cell.dataset.cell);
      if (S.selection.cells.has(index)) {
        S.selection.cells.delete(index);
        cell.classList.remove("on");
      } else {
        S.selection.cells.add(index);
        cell.classList.add("on");
      }
    }
  });

  function showRerollError(message) {
    const el = $("#reroll-error");
    if (!el) return;
    el.textContent = window.UNZZZ_I18N?.t(message) || message;
    el.hidden = false;
    if (S.rerollErrorTimer) clearTimeout(S.rerollErrorTimer);
    S.rerollErrorTimer = setTimeout(() => {
      S.rerollErrorTimer = null;
      el.hidden = true;
      el.textContent = "";
    }, 5000);
  }

  function openRerollDialog() {
    if (!S.data?.reroll_available || S.submitting) return;
    const dialog = $("#reroll-dialog");
    if (!dialog) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  }

  async function confirmReroll() {
    if (S.submitting || !S.data?.reroll_available) return;
    const dialog = $("#reroll-dialog");
    if (dialog?.open) dialog.close();
    else dialog?.removeAttribute("open");
    S.submitting = true;
    S.epoch += 1;
    const rerollBtn = $("#reroll-btn");
    const confirmBtn = $("#reroll-confirm");
    if (rerollBtn) rerollBtn.disabled = true;
    if (confirmBtn) confirmBtn.disabled = true;
    try {
      const res = await fetch(`/api/s/${encodeURIComponent(token)}/reroll`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-Unzzz-Csrf": "1",
        },
        body: "{}",
      });
      let body = null;
      try { body = await res.json(); } catch (_err) { /* noop */ }
      if (!res.ok || !body?.ok) {
        showRerollError(body?.error || "Could not get a new challenge. Try again.");
        if (res.status === 409) {
          const refresh = await fetch(`/api/s/${encodeURIComponent(token)}`, {
            headers: { Accept: "application/json" }, cache: "no-store",
          }).catch(() => null);
          const refreshed = refresh ? await refresh.json().catch(() => null) : null;
          if (refreshed?.ok && refreshed.challenge) {
            S.epoch += 1;
            S.data = refreshed.challenge;
            S.offset = refreshed.challenge.server_time - Date.now() / 1000;
            render();
          }
        }
        return;
      }
      S.epoch += 1;
      const nextData = body.challenge;
      S.data = nextData;
      S.offset = nextData.server_time - Date.now() / 1000;
      resetSelection();
      render();
      if (nextData.state === "ringing") startPolling();
      else stopPolling();
    } catch (_err) {
      showRerollError("Network error — could not get a new challenge. Try again.");
    } finally {
      S.submitting = false;
      if (rerollBtn) rerollBtn.disabled = false;
      if (confirmBtn) confirmBtn.disabled = false;
    }
  }

  async function fetchState(initial = false) {
    const epoch = S.epoch;
    let res;
    try {
      res = await fetch(`/api/s/${encodeURIComponent(token)}`, {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
    } catch (_err) {
      if (initial) showError("Cannot reach the alarm server. Check that you are on the same network and reload.");
      return;
    }
    let body = null;
    try { body = await res.json(); } catch (_err) { /* noop */ }
    if (epoch !== S.epoch) return;
    if (!res.ok || !body?.ok) {
      if (initial) showError(body?.error || "This shortlink is not valid.");
      return;
    }
    if (
      S.revealUntil > Date.now()
      && body.challenge.state === "ringing"
      && !body.challenge.answered
    ) {
      S.offset = body.challenge.server_time - Date.now() / 1000;
      return;
    }
    const prev = S.data;
    S.data = body.challenge;
    applyTheme(S.data.ui_theme);
    S.offset = body.challenge.server_time - Date.now() / 1000;
    const back = $("#back-link");
    if (back) back.href = body.challenge.alarm_slug ? `/${body.challenge.alarm_slug}` : "/";

    // A background refresh must not wipe a half-typed answer. If the question
    // and state are unchanged, update only the participants block.
    const sameQuestion = prev && prev.state === "ringing" && !prev.answered
      && S.data.state === "ringing" && !S.data.answered
      && prev.question === S.data.question
      && (prev.challenge_type || "") === (S.data.challenge_type || "")
      && JSON.stringify(prev.payload || {}) === JSON.stringify(S.data.payload || {})
      && $("#answer-area");
    if (sameQuestion) {
      const host = $("#participants");
      if (host) {
        host.innerHTML = participantsHtml(S.data);
        applyProgressWidths();
      }
      tick();
      return;
    }

    render();
    tick();
    if (S.data.state === "ringing") startPolling();
    else stopPolling();
  }

  async function submitAnswer(event) {
    event.preventDefault();
    if (S.submitting || !S.data || S.revealUntil > Date.now()) return;
    const data = S.data;
    const type = data.challenge_type || (data.answer_type === "text" ? "text" : "math");
    const feedback = $("#feedback");
    let value;
    if (type === "choice") {
      value = S.selection.choice;
      if (!value) {
        feedback.textContent = "Choose one option first.";
        feedback.className = "feedback bad";
        return;
      }
    } else if (type === "color") {
      value = S.selection.color;
      if (!value) {
        feedback.textContent = "Tap a colour first.";
        feedback.className = "feedback bad";
        return;
      }
    } else if (type === "pattern") {
      value = Array.from(S.selection.cells).sort((a, b) => a - b);
      if (!value.length) {
        feedback.textContent = "Paint at least one cell first.";
        feedback.className = "feedback bad";
        return;
      }
    } else if (type === "hold") {
      if (!S.holdDone) {
        feedback.textContent = "Hold the button for the full time first.";
        feedback.className = "feedback bad";
        return;
      }
      value = "held";
    } else if (type === "dice") {
      const input = $("#answer");
      value = input.value.trim();
      if (!value) {
        feedback.textContent = "Roll the die first.";
        feedback.className = "feedback bad";
        return;
      }
    } else if (type === "game2048") {
      const input = $("#answer");
      value = input.value.trim();
      const target = String(Number(S.data?.payload?.target) || 128);
      if (value !== target) {
        feedback.textContent = `Reach the ${target} tile first.`;
        feedback.className = "feedback bad";
        return;
      }
    } else if (["snake", "whac", "dino", "tileflip", "breakout", "flappy"].includes(type)) {
      const input = $("#answer");
      value = input.value.trim();
      if (!value) {
        feedback.textContent = "Finish the game first.";
        feedback.className = "feedback bad";
        return;
      }
    } else if (STRUCTURED_TYPES.has(type)) {
      const input = $("#answer");
      const raw = input.value.trim();
      if (!raw) {
        feedback.textContent = type === "minisudoku"
          ? "Fill every blank cell first." : "Finish the challenge first.";
        feedback.className = "feedback bad";
        return;
      }
      try {
        value = JSON.parse(raw);
      } catch (_err) {
        feedback.textContent = "Finish the challenge first.";
        feedback.className = "feedback bad";
        return;
      }
      if (type === "minisudoku"
        && (!Array.isArray(value) || value.length !== 16
          || value.some((item) => !Number.isInteger(item) || item < 1 || item > 4))) {
        feedback.textContent = "Fill every blank cell first.";
        feedback.className = "feedback bad";
        return;
      }
    } else {
      const input = $("#answer");
      value = input.value.trim();
      const isText = type === "text" || type === "typing";
      if (isText && !value) {
        feedback.textContent = "Enter an answer.";
        feedback.className = "feedback bad";
        input.focus();
        return;
      }
      if (!isText && !/^-?\d{1,9}$/.test(value)) {
        feedback.textContent = "Enter a whole number.";
        feedback.className = "feedback bad";
        input.focus();
        return;
      }
    }
    S.submitting = true;
    S.epoch += 1;
    const button = $("#answer-btn");
    if (button) {
      button.disabled = true;
      button.textContent = "Checking…";
    }
    try {
      const res = await fetch(`/api/s/${encodeURIComponent(token)}/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", "X-Unzzz-Csrf": "1" },
        body: JSON.stringify({ answer: value }),
      });
      let body = null;
      try { body = await res.json(); } catch (_err) { /* noop */ }
      if (!res.ok || !body?.ok) {
        feedback.textContent = body?.error || "Could not check the answer. Try again.";
        feedback.className = "feedback bad";
        return;
      }
      const nextData = body.answer;
      if (
        body.status === "correct"
        && body.partial
        && typeof body.correct_answer === "string"
      ) {
        S.revealUntil = Date.now() + 3000;
        const nextOffset = nextData.server_time - Date.now() / 1000;
        const field = $("#answer");
        if (field) field.disabled = true;
        if (feedback) {
          feedback.textContent = `Accepted — the exact answer is “${body.correct_answer}”. Next challenge in 3 seconds…`;
          feedback.className = "feedback ok";
        }
        if (button) {
          button.disabled = true;
          button.textContent = "Next question…";
        }
        setTimeout(() => {
          S.epoch += 1;
          S.data = nextData;
          S.offset = nextOffset;
          S.revealUntil = 0;
          const input = $("#answer");
          if (input) input.disabled = false;
          resetSelection();
          render();
          if (!body.intermediate && !body.all_done && S.data.required > 1) {
            const fb = $("#feedback");
            if (fb) {
              fb.textContent = `Correct — ${S.data.solved}/${S.data.required} challenges passed.`;
              fb.className = "feedback ok";
            }
          }
          if (body.all_done) stopPolling();
          else startPolling();
        }, 3000);
        return;
      }
      if (
        body.status === "wrong"
        && (type === "choice" || type === "random_choice" || type === "text")
        && typeof body.correct_answer === "string"
      ) {
        S.revealUntil = Date.now() + 3000;
        const nextOffset = nextData.server_time - Date.now() / 1000;
        $$(".choice-option").forEach((el) => {
          el.disabled = true;
          if (el.dataset.choice === body.correct_answer) {
            el.classList.add("correct-answer");
          } else if (S.selection.choice && el.dataset.choice === S.selection.choice) {
            el.classList.add("wrong-answer");
          }
        });
        const field = $("#answer");
        if (field) field.disabled = true;
        const q = $("#question");
        if (q) {
          q.classList.add("shake");
          setTimeout(() => q.classList.remove("shake"), 400);
        }
        if (feedback) {
          feedback.textContent = `Not right — the correct answer is “${body.correct_answer}”. Next question in 3 seconds…`;
          feedback.className = "feedback bad";
        }
        if (button) {
          button.disabled = true;
          button.textContent = "Next question…";
        }
        setTimeout(() => {
          S.epoch += 1;
          S.data = nextData;
          S.offset = nextOffset;
          S.revealUntil = 0;
          const input = $("#answer");
          if (input) input.disabled = false;
          resetSelection();
          render();
        }, 3000);
        return;
      }
      S.epoch += 1;
      S.data = nextData;
      S.offset = nextData.server_time - Date.now() / 1000;
      if (body.status === "wrong") {
        resetSelection();
        render();
        const q = $("#question");
        if (q) {
          q.classList.add("shake");
          setTimeout(() => q.classList.remove("shake"), 400);
        }
        const fb = $("#feedback");
        if (fb) {
          fb.textContent = body.message || "Not right. Here is a new question.";
          fb.className = "feedback bad";
        }
        const field = $("#answer");
        if (field) { field.value = ""; field.focus(); }
        return;
      }
      render();
      if (body.status === "correct") {
        if (!body.intermediate && !body.all_done && S.data.required > 1) {
          const fb = $("#feedback");
          if (fb) {
            fb.textContent = `Correct — ${S.data.solved}/${S.data.required} challenges passed.`;
            fb.className = "feedback ok";
          }
        }
        if (body.all_done) {
          // Nothing else to do; polling stops because state is completed.
          stopPolling();
        } else {
          startPolling();
        }
      }
    } catch (_err) {
      feedback.textContent = "Network error — the answer was not sent. Try again.";
      feedback.className = "feedback bad";
    } finally {
      S.submitting = false;
      const btn = $("#answer-btn");
      if (btn) {
        if (S.revealUntil > Date.now()) {
          btn.disabled = true;
          btn.textContent = "Next question…";
        } else {
          btn.disabled = false;
          btn.textContent = "Answer";
        }
      }
    }
  }

  function showError(message) {
    stopPolling();
    setHeader("Shortlink", "Hmm.", message);
    $("#content").innerHTML = `
      <div class="challenge-result">
        <div class="result-icon bad">!</div>
        <h2>This link did not work</h2>
        <p>${esc(message)} Ask the person who set the alarm for a fresh shortlink.</p>
      </div>`;
  }

  function startPolling() {
    if (S.timer) return;
    S.timer = setInterval(() => fetchState(false), 2500);
  }

  function stopPolling() {
    if (S.timer) { clearInterval(S.timer); S.timer = null; }
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) fetchState(false);
  });

  $("#reroll-btn")?.addEventListener("click", openRerollDialog);
  $("#reroll-confirm")?.addEventListener("click", confirmReroll);

  setInterval(tick, 1000);
  tick();
  fetchState(true);
})();
