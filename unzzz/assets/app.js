/* unzzz control panel — vanilla JS, no build step. */
(() => {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const esc = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));

  const UI_THEMES = ["green", "red", "yellow", "blue", "violet"];

  function applyTheme(theme) {
    const value = UI_THEMES.includes(theme) ? theme : "green";
    document.documentElement.dataset.theme = value;
  }

  const S = {
    data: null,
    offset: 0,
    view: localStorage.getItem("unzzz-view") || "alarms",
    busy: false,
    pollTimer: null,
    clockTimer: null,
    sig: {},
    editor: null,
    bound: false,
    settingsLoaded: false,
    devicesLoaded: false,
    deviceDirty: false,
    audioBackendDirty: false,
    questionEditId: null,
    prevActive: null,
    toastTimer: null,
  };

  class ApiError extends Error {
    constructor(message, status, data) {
      super(message);
      this.status = status;
      this.data = data;
    }
  }

  // ------------------------------------------------------------------ api
  async function api(path, opts = {}) {
    const method = opts.method || "GET";
    const headers = { Accept: "application/json", ...(opts.headers || {}) };
    const init = { method, credentials: "same-origin", headers };
    if (opts.body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(opts.body);
    }
    if (method !== "GET") headers["X-Unzzz-Csrf"] = "1";
    let res;
    try {
      res = await fetch(path, init);
    } catch (_err) {
      throw new ApiError("Cannot reach the server", 0, null);
    }
    let data = null;
    try { data = await res.json(); } catch (_err) { /* empty body */ }
    if (res.status === 401 && !path.startsWith("/api/login") && !path.startsWith("/api/setup")) {
      showAuth("login");
      throw new ApiError(data?.error || "Please sign in", 401, data);
    }
    if (!res.ok || (data && data.ok === false)) {
      throw new ApiError(data?.error || `Request failed (${res.status})`, res.status, data);
    }
    return data;
  }

  // -------------------------------------------------------------- helpers
  const I18N = () => window.UNZZZ_I18N;
  const LOCALE = () => I18N()?.locale || undefined;

  function tz() { return S.data?.timezone || "UTC"; }

  function fmtHM(ts) {
    if (!ts) return "--:--";
    return new Intl.DateTimeFormat(LOCALE(), {
      timeZone: tz(), hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).format(new Date(ts * 1000));
  }

  function fmtClock(ts, withSeconds = false) {
    return new Intl.DateTimeFormat(LOCALE(), {
      timeZone: tz(), hour: "2-digit", minute: "2-digit", hourCycle: "h23",
      ...(withSeconds ? { second: "2-digit" } : {}),
    }).format(new Date(ts * 1000));
  }

  function fmtDate(ts) {
    return new Intl.DateTimeFormat(LOCALE(), {
      timeZone: tz(), weekday: "short", day: "2-digit", month: "short",
    }).format(new Date(ts * 1000));
  }

  function fmtDateTime(ts) {
    return new Intl.DateTimeFormat(LOCALE(), {
      timeZone: tz(), weekday: "short", day: "2-digit", month: "short",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).format(new Date(ts * 1000));
  }

  function serverNow() { return Date.now() / 1000 + S.offset; }

  function durationText(seconds) {
    seconds = Math.max(0, Math.floor(seconds));
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
    if (m > 0) return `${m}m ${String(s).padStart(2, "0")}s`;
    return `${s}s`;
  }

  function countdownText(target) {
    return I18N()?.countdown(target - serverNow()) || "any moment now";
  }

  function toast(message, kind = "ok") {
    const el = $("#toast");
    el.textContent = message;
    el.className = `toast show${kind === "error" ? " error" : ""}`;
    el.hidden = false;
    clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(() => {
      el.classList.remove("show");
      el.hidden = true;
    }, 3600);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast("Shortlink copied");
    } catch (_err) {
      // Clipboard API needs a secure context; plain HTTP on the LAN does not have one.
      window.prompt("Copy this shortlink:", text);
    }
  }

  function confirmAction({ title, text, confirmLabel = "Confirm", danger = true }) {
    const dialog = $("#confirm-dialog");
    if (dialog.open) return Promise.resolve(false);
    $("#confirm-title").textContent = title;
    $("#confirm-text").textContent = text;
    const ok = $("#confirm-ok");
    ok.textContent = confirmLabel;
    ok.className = `btn ${danger ? "danger" : "primary"}`;
    return new Promise((resolve) => {
      const onClose = () => {
        dialog.removeEventListener("close", onClose);
        resolve(dialog.returnValue === "confirm");
      };
      dialog.addEventListener("close", onClose);
      dialog.returnValue = "cancel";
      if (typeof dialog.showModal === "function") dialog.showModal();
      else { resolve(false); }
    });
  }

  function setView(view) {
    const views = ["alarms", "users", "challenges", "links", "music", "logs", "settings"];
    if (!views.includes(view)) view = "alarms";
    S.view = view;
    localStorage.setItem("unzzz-view", view);
    $$(".tab").forEach((tab) => {
      const active = tab.dataset.view === view;
      tab.classList.toggle("active", active);
      if (active) tab.scrollIntoView({ block: "nearest", inline: "center" });
    });
    $$(".view").forEach((section) => { section.hidden = section.id !== `view-${view}`; });
    if (view === "logs" && S.data && !S.sig.history) renderHistory(S.data);
    if (view === "settings" && S.data) loadAudioDevices();
  }

  // ---------------------------------------------------------------- screens
  function showAuth(mode) {
    stopTimers();
    S.data = null;
    S.sig = {};
    S.settingsLoaded = false;
    S.devicesLoaded = false;
    S.deviceDirty = false;
    S.questionEditId = null;
    S.prevActive = null;
    $("#app").hidden = true;
    $("#screen-loading").hidden = true;
    $("#screen-auth").hidden = false;
    $("#login-form").hidden = mode !== "login";
    $("#setup-form").hidden = mode !== "setup";
    $("#auth-version").textContent = "2.6.6";
    $("#login-error").textContent = "";
    $("#setup-error").textContent = "";
    setTimeout(() => {
      const input = mode === "login" ? $("#login-password") : $("#setup-password");
      if (input) input.focus();
    }, 30);
  }

  function showApp(data) {
    S.data = data;
    S.offset = data.server_time - Date.now() / 1000;
    $("#screen-loading").hidden = true;
    $("#screen-auth").hidden = true;
    $("#app").hidden = false;
    $("#version").textContent = data.version;
    $("#tz-label").textContent = data.timezone;
    if (!S.bound) { bindUI(); S.bound = true; }
    setView(S.view);
    applyState(data);
    startTimers();
  }

  function startTimers() {
    if (!S.pollTimer) S.pollTimer = setInterval(refresh, 2500);
    if (!S.clockTimer) S.clockTimer = setInterval(tickClock, 1000);
    tickClock();
  }

  function stopTimers() {
    if (S.pollTimer) { clearInterval(S.pollTimer); S.pollTimer = null; }
    if (S.clockTimer) { clearInterval(S.clockTimer); S.clockTimer = null; }
  }

  async function boot() {
    let res;
    try {
      res = await fetch("/api/state", { credentials: "same-origin" });
    } catch (_err) {
      showAuth("login");
      $("#login-error").textContent = "Cannot reach the server.";
      return;
    }
    let data = null;
    try { data = await res.json(); } catch (_err) { /* noop */ }
    if (data && data.needs_setup) { showAuth("setup"); return; }
    if (res.status === 401 || !data || !data.ok) {
      showAuth("login");
      return;
    }
    showApp(data);
  }

  async function refresh() {
    if (S.busy || !S.data) return;
    S.busy = true;
    try {
      const data = await api("/api/state");
      applyState(data);
    } catch (err) {
      if (err.status !== 401 && err.status !== 0) console.warn("refresh failed:", err.message);
      if (err.status === 401) showAuth("login");
    } finally {
      S.busy = false;
    }
  }

  // ------------------------------------------------------------------ state
  function applyState(data) {
    const previous = S.data;
    S.data = data;
    applyTheme(data.settings?.ui_theme_resolved || data.settings?.ui_theme || "green");
    S.offset = data.server_time - Date.now() / 1000;
    $("#tz-label").textContent = data.timezone;
    $("#version").textContent = data.version;
    $("#tab-alarm-count").textContent = String(data.alarms.length);
    const activeUsers = data.users.filter((u) => u.active).length;
    $("#tab-user-count").textContent = `${activeUsers}/${data.users.length}`;

    const activeIds = new Set(data.active_events.map((e) => e.id));
    if (previous && S.prevActive !== null) {
      const had = S.prevActive;
      const still = [...had].some((id) => activeIds.has(id));
      if (had.size > 0 && !still) toast("Alarm silenced. Nice work.");
    }
    S.prevActive = activeIds;

    renderAudioWarning();
    renderAlarms(data);
    renderUsers(data);
    renderQuestions(data);
    renderChallengePreviews();
    renderLinks(data);
    renderMusic(data);
    renderHistory(data);
    renderServiceLogs(data);
    renderSettings(data);
    renderRingDock(data);
    tickClock();
  }

  function sigOf(obj) { return JSON.stringify(obj); }

  // ---------------------------------------------------------------- alarms
  function baseUrl() {
    return S.data?.settings?.effective_base_url || location.origin;
  }

  function alarmParticipants(alarm) {
    return alarm?.participants || [];
  }

  const CHALLENGE_TYPE_LABEL = {
    math: "Maths",
    text: "Text",
    choice: "Choice",
    random_choice: "Random choice",
    color: "Colour",
    pattern: "Pattern",
    hold: "Button hold",
    typing: "Typing test",
    dice: "Roll dice",
    game2048: "2048",
    snake: "Snake",
    whac: "Whac-A-Mole",
    dino: "Dino run",
    simon: "Simon Says",
    tileflip: "Tile flip",
    stroop: "Stroop test",
    schulte: "Schulte grid",
    lightsout: "Lights Out",
    minisudoku: "Mini Sudoku",
    slidepuzzle: "Sliding puzzle",
    breakout: "Brick breaker",
    flappy: "Flappy tap",
    sortbars: "Sort bars",
    rhythm: "Rhythm tap",
    sliders: "Slider mix",
  };

  const PLAN_OPTIONS = [
    ["math", "Generated maths"],
    ["text", "Text question"],
    ["choice", "Multiple choice"],
    ["color", "Colour match"],
    ["pattern", "Pattern paint"],
    ["hold", "Button hold"],
    ["typing", "Typing test"],
    ["dice", "Roll dice"],
    ["game2048", "2048"],
    ["snake", "Snake"],
    ["whac", "Whac-A-Mole"],
    ["dino", "Dino run"],
    ["simon", "Simon Says"],
    ["tileflip", "Tile flip"],
    ["stroop", "Stroop test"],
    ["schulte", "Schulte grid"],
    ["lightsout", "Lights Out"],
    ["minisudoku", "Mini Sudoku"],
    ["slidepuzzle", "Sliding puzzle"],
    ["breakout", "Brick breaker"],
    ["flappy", "Flappy tap"],
    ["sortbars", "Sort bars"],
    ["rhythm", "Rhythm tap"],
    ["sliders", "Slider mix"],
  ];

  const CHALLENGE_PARAMS = {
    pattern: { label: "Size", options: [3, 6, 9], def: 3 },
    game2048: { label: "Target", options: [64, 128, 256, 512, 1024, 2048], def: 128 },
    snake: { label: "Apples", min: 5, max: 50, step: 5, def: 10 },
    whac: { label: "Moles", min: 5, max: 30, step: 5, def: 10 },
    dino: { label: "Obstacles", min: 5, max: 30, step: 5, def: 15 },
    breakout: { label: "Bricks", min: 4, max: 16, step: 4, def: 16 },
    flappy: { label: "Gaps", min: 5, max: 20, step: 5, def: 10 },
    tileflip: { label: "Pairs", min: 4, max: 8, step: 1, def: 8 },
    simon: { label: "Length", min: 3, max: 8, step: 1, def: 5 },
    stroop: { label: "Streak", min: 3, max: 10, step: 1, def: 6 },
    schulte: { label: "Size", min: 3, max: 5, step: 1, def: 4 },
    choice: { label: "Questions", min: 1, max: 10, step: 1, def: 1 },
  };

  const CHALLENGE_TYPE_HINT = {
    simon: "Watch a colour sequence and tap it back.",
    tileflip: "Match all pairs in a 4×4 grid.",
    stroop: "Tap the ink colour, not the word, for a streak.",
    schulte: "Tap the numbers in ascending order.",
    lightsout: "Tap each lit light to turn it off.",
    minisudoku: "Fill a 4×4 Sudoku using 1–4.",
    slidepuzzle: "Slide the tiles back into order.",
    breakout: "Clear the bricks with a draggable paddle.",
    flappy: "Tap to fly through the gaps.",
    sortbars: "Tap two bars to swap them into order.",
    rhythm: "Tap along with the flashing beat.",
    sliders: "Match the target RGB colour with three sliders.",
    game2048: "Slide tiles to reach the target tile.",
    snake: "Eat apples without crashing.",
    whac: "Hit moles.",
    dino: "Jump over obstacles; hold for a higher jump.",
  };

  function paramConfig(type) {
    return CHALLENGE_PARAMS[type] || null;
  }

  function defaultParam(type, fallback) {
    const cfg = paramConfig(type);
    if (!cfg) return undefined;
    const raw = fallback ?? cfg.def;
    const value = Number(raw);
    return Number.isFinite(value) ? value : cfg.def;
  }

  function normalizePlanItem(item, fallbackType = "math") {
    const raw = typeof item === "string" ? { type: item } : (item || {});
    let type = raw.type || fallbackType || "math";
    let legacy = null;
    const match = /^pattern([369])$/.exec(type);
    if (match) {
      type = "pattern";
      legacy = Number(match[1]);
    }
    if (type === "random_choice") type = "choice";
    if (!paramConfig(type)) return { type };
    const value = raw.param ?? raw.size ?? legacy;
    return { type, param: defaultParam(type, value) };
  }

  function planValueToDescriptor(value) {
    return normalizePlanItem({ type: value || "math" });
  }

  function descriptorToValue(item) {
    if (!item) return "math";
    if (item.type === "pattern") return "pattern";
    return item.type || "math";
  }

  function planOptionsHtml(selected) {
    return PLAN_OPTIONS.map(([value, label]) =>
      `<option value="${value}"${value === selected ? " selected" : ""}>${label}</option>`
    ).join("");
  }

  function paramControlHtml(type, value) {
    const cfg = paramConfig(type);
    if (!cfg) return "";
    const current = defaultParam(type, value);
    if (cfg.options) {
      return `<select class="plan-param" data-param-control aria-label="${esc(cfg.label)}" title="${esc(cfg.label)}">` +
        cfg.options.map((option) =>
          `<option value="${option}"${Number(option) === Number(current) ? " selected" : ""}>${option}</option>`
        ).join("") + "</select>";
    }
    return `<input class="plan-param" type="number" data-param-control min="${cfg.min}" max="${cfg.max}" step="${cfg.step}" value="${current}" aria-label="${esc(cfg.label)}" title="${esc(cfg.label)}">`;
  }

  function ensureChallengePlan(count, randomOrder = false) {
    if (!Array.isArray(S.challengePlan)) S.challengePlan = [];
    S.challengePlan = S.challengePlan.map((item) => normalizePlanItem(item));
    if (!S.challengePlan.length) S.challengePlan = [normalizePlanItem({ type: "math" })];
    if (!randomOrder) {
      const fallback = normalizePlanItem(S.challengePlan[S.challengePlan.length - 1] || { type: "math" });
      while (S.challengePlan.length < count) S.challengePlan.push({ ...fallback });
      if (S.challengePlan.length > count) S.challengePlan.length = count;
    }
  }

  function renderChallengePlan(count, randomOrder = false) {
    const host = $("#challenge-plan-list");
    if (!host) return;
    ensureChallengePlan(count, randomOrder);
    const items = randomOrder ? S.challengePlan : S.challengePlan.slice(0, count);
    host.innerHTML = items.map((item, index) => {
      const type = item.type || "math";
      const param = descriptorParamValue(item);
      const remove = randomOrder
        ? `<button class="btn ghost tiny plan-remove" type="button" data-plan-move="remove" data-plan-index="${index}"${items.length <= 1 ? " disabled" : ""} aria-label="Remove challenge">✕</button>`
        : "";
      return `
      <div class="plan-step" data-plan-index="${index}">
        <span class="plan-order">${index + 1}</span>
        <select data-plan-type aria-label="Challenge ${index + 1}">${planOptionsHtml(descriptorToValue(item))}</select>
        ${paramControlHtml(type, param)}
        <button class="btn ghost tiny" type="button" data-plan-move="up" data-plan-index="${index}"${index === 0 ? " disabled" : ""} aria-label="Move up">↑</button>
        <button class="btn ghost tiny" type="button" data-plan-move="down" data-plan-index="${index}"${index === items.length - 1 ? " disabled" : ""} aria-label="Move down">↓</button>
        ${remove}
      </div>`;
    }).join("");
  }

  function descriptorParamValue(item) {
    const type = item?.type || "math";
    if (!paramConfig(type)) return undefined;
    return defaultParam(type, item?.param ?? item?.size);
  }

  function syncPlanFromDom() {
    const host = $("#challenge-plan-list");
    if (!host) return;
    $$(".plan-step[data-plan-index]", host).forEach((row) => {
      const index = Number(row.dataset.planIndex);
      const typeSelect = row.querySelector("[data-plan-type]");
      const paramControl = row.querySelector("[data-param-control]");
      const type = typeSelect?.value || "math";
      const item = { type };
      if (paramConfig(type)) {
        const fallback = descriptorParamValue(S.challengePlan[index]);
        const value = paramControl ? Number(paramControl.value) : fallback;
        item.param = Number.isFinite(value) ? value : defaultParam(type);
      }
      S.challengePlan[index] = item;
    });
  }

  function currentChallengePlan() {
    const randomOrder = $("#alarm-challenge-order")?.value === "random";
    const count = Math.max(1, Math.min(10, Number($("#alarm-challenge-count").value) || 1));
    if (!randomOrder && count <= 1) {
      const type = $("#alarm-challenge-type")?.value || "math";
      const item = { type };
      if (paramConfig(type)) {
        const control = $("#single-param-host [data-param-control]");
        const fallback = descriptorParamValue(S.challengePlan?.[0]);
        const value = control ? Number(control.value) : fallback;
        item.param = Number.isFinite(value) ? value : defaultParam(type);
      }
      S.challengePlan = [item];
      return [item];
    }
    syncPlanFromDom();
    if (randomOrder) return S.challengePlan.slice();
    return S.challengePlan.slice(0, count);
  }

  function completionText(alarm) {
    if (alarm.mode !== "challenge") return "Standard";
    const count = alarmParticipants(alarm).length;
    const typeLabel = CHALLENGE_TYPE_LABEL[alarm.challenge_type] || "Maths";
    const type = I18N()?.translate(typeLabel) || typeLabel;
    const each = alarm.challenge_count > 1
      ? (I18N()?.t("card.each", { n: alarm.challenge_count }) || ` · ${alarm.challenge_count} each`)
      : "";
    if (alarm.completion_mode === "count") {
      return (I18N()?.t("card.count", { type, count, target: alarm.target_count })
        || `${type} · ${count} selected · stops after ${alarm.target_count} answers`) + each;
    }
    return (I18N()?.t("card.all", { type, count })
      || `${type} · ${count} selected · all must answer`) + each;
  }

  function openLinkDialog(alarm) {
    if (!alarm || !alarm.slug) return;
    const link = alarm.link || `${baseUrl()}/${alarm.slug}`;
    S.currentLink = link;
    $("#link-title").textContent = `${alarm.label} · shortlink`;
    $("#link-url").textContent = link;
    const qr = $("#link-qr");
    qr.src = `${alarm.qr_url || `/qr/${alarm.slug}.svg`}?v=${Date.now()}`;
    $("#open-link").href = link;
    const dialog = $("#link-dialog");
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  }

  function closeLinkDialog() {
    const dialog = $("#link-dialog");
    if (dialog.open) dialog.close();
    else dialog.removeAttribute("open");
  }

  function renderAlarms(data) {
    const sig = sigOf(data.alarms) + sigOf(data.active_events.map((e) => [e.id, e.state]));
    const host = $("#alarms");
    if (S.sig.alarms === sig) return;
    S.sig.alarms = sig;

    host.innerHTML = data.alarms.map((alarm) => {
      const ringing = data.active_events.some(
        (e) => e.alarm_id === alarm.id && (e.state === "ringing" || e.state === "snoozed")
      );
      const snoozed = data.active_events.some((e) => e.alarm_id === alarm.id && e.state === "snoozed");
      const modeBadge = ringing
        ? `<span class="live-tag">${snoozed ? "Snoozed" : "Ringing"}</span>`
        : `<span class="badge ${alarm.mode === "challenge" ? "challenge" : ""}">${alarm.mode === "challenge" ? "Challenge" : "Standard"}</span>`;
      const nextText = !alarm.enabled
        ? "Paused"
        : ringing
          ? (snoozed ? "Snoozed — will ring again" : "Ringing right now")
          : (alarm.next_fire ? (I18N()?.next(alarm.next_fire, serverNow()) || alarm.next_human) : alarm.next_human);
      const extras = [];
      if (alarm.mode === "challenge") extras.push(completionText(alarm));
      if (alarm.skip_next) extras.push("Next ring skipped");
      if (alarm.muted) extras.push("Muted — no sound");
      if (alarm.music_name) extras.push(I18N()?.t("card.music", { name: alarm.music_name }) || `Music · ${alarm.music_name}`);
      return `
        <article class="alarm-card${alarm.enabled ? "" : " off"}${ringing ? " ringing" : ""}">
          <div class="alarm-top">
            <div class="alarm-time">${esc(alarm.time)}</div>
            ${modeBadge}
          </div>
          <div class="alarm-label" title="${esc(alarm.label)}">${esc(alarm.label)}</div>
          <div class="alarm-days">${esc(I18N()?.days(alarm) || alarm.days_text)}</div>
          ${extras.length ? `<div class="alarm-detail">${esc(extras.join(" · "))}</div>` : ""}
          <div class="alarm-next">${esc(nextText)}</div>
          <div class="alarm-actions">
            <button class="switch${alarm.enabled ? " on" : ""}" type="button" role="switch"
                    aria-checked="${alarm.enabled}" aria-label="Toggle ${esc(alarm.label)}"
                    data-action="toggle" data-id="${alarm.id}"><span></span></button>
            <span class="spacer"></span>
            ${alarm.slug ? `<button class="btn ghost tiny" type="button" data-action="link" data-id="${alarm.id}" title="Shortlink and QR code">QR</button>` : ""}
            ${alarm.enabled && alarm.next_fire ? `<button class="btn ghost tiny" type="button" data-action="skip" data-id="${alarm.id}" data-skip="${alarm.skip_next ? "0" : "1"}" title="Skip the next scheduled ring">${alarm.skip_next ? "Undo skip" : "Skip next"}</button>` : ""}
            <button class="btn ghost tiny" type="button" data-action="ring" data-id="${alarm.id}"${ringing ? " disabled" : ""}>${ringing ? (snoozed ? "Snoozed" : "Ringing") : "Ring now"}</button>
            <button class="btn ghost tiny" type="button" data-action="duplicate" data-id="${alarm.id}" title="Copy alarm">Copy</button>
            <button class="btn tiny" type="button" data-action="edit" data-id="${alarm.id}">Edit</button>
          </div>
        </article>`;
    }).join("");

    $("#alarms-empty").hidden = data.alarms.length > 0;
    $("#alarm-count").textContent = data.alarms.length
      ? `${data.alarms.length} total · ${data.alarms.filter((a) => a.enabled).length} enabled`
      : "";
  }

  function findAlarm(id) {
    return S.data?.alarms.find((a) => a.id === Number(id)) || null;
  }

  async function toggleAlarm(id, enabled) {
    try {
      await api(`/api/alarms/${id}/toggle`, { method: "POST", body: { enabled } });
      await refresh();
      toast(enabled ? "Alarm enabled" : "Alarm paused");
    } catch (err) { toast(err.message, "error"); }
  }

  async function skipAlarm(id, skip) {
    try {
      await api(`/api/alarms/${id}/skip`, { method: "POST", body: { skip } });
      await refresh();
      toast(skip ? "Next ring will be skipped" : "Skip cancelled");
    } catch (err) { toast(err.message, "error"); }
  }

  async function duplicateAlarm(id) {
    try {
      await api(`/api/alarms/${id}/duplicate`, { method: "POST", body: {} });
      await refresh();
      toast("Alarm copied");
    } catch (err) { toast(err.message, "error"); }
  }

  async function ringNow(id) {
    const alarm = findAlarm(id);
    const ok = await confirmAction({
      title: "Ring this alarm now?",
      text: `${alarm ? alarm.label : "This alarm"} will start on the server speaker immediately.`,
      confirmLabel: "Ring now",
      danger: false,
    });
    if (!ok) return;
    try {
      await api(`/api/alarms/${id}/ring`, { method: "POST", body: {} });
      await refresh();
      toast("Alarm ringing");
    } catch (err) { toast(err.message, "error"); }
  }

  // ------------------------------------------------------------ alarm modal
  function randomSlug() {
    const bytes = new Uint8Array(4);
    crypto.getRandomValues(bytes);
    return "alarm-" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function renderParticipantPicker(selectedIds) {
    const selected = new Set((selectedIds || []).map(Number));
    const users = S.data?.users || [];
    const host = $("#alarm-users");
    if (!users.length) {
      host.innerHTML = `<span class="picker-empty">No users yet. Add people in the Users tab first.</span>`;
      updateParticipantCount();
      return;
    }
    host.innerHTML = users.map((user) => `
      <label class="pick-user${selected.has(user.id) ? " checked" : ""}${user.active ? "" : " paused"}">
        <input type="checkbox" value="${user.id}"${selected.has(user.id) ? " checked" : ""}>
        <span>${esc(user.name)}</span>
        ${user.active ? "" : "<small>paused</small>"}
      </label>`).join("");
    updateParticipantCount();
  }

  function selectedParticipantIds() {
    return $$("#alarm-users input:checked").map((input) => Number(input.value));
  }

  function updateParticipantCount() {
    const max = S.data?.limits?.max_alarm_users || 6;
    const count = selectedParticipantIds().length;
    $("#participant-count").textContent = `${count} / ${max} selected`;
    $$("#alarm-users .pick-user").forEach((label) => {
      label.classList.toggle("checked", $("input", label).checked);
    });
  }

  function updateSlugPreview() {
    const value = $("#alarm-slug").value.trim().toLowerCase();
    const preview = value ? `${baseUrl()}/${value}` : `${baseUrl()}/<auto-generated>`;
    $("#slug-preview").textContent = preview;
  }

  function updateRandomLimits(planLength, count, randomOrder) {
    const randomMin = $("#alarm-random-min");
    const randomMax = $("#alarm-random-max");
    if (!randomOrder) {
      randomMin.max = String(count);
      randomMax.max = String(count);
      randomMin.value = String(count);
      randomMax.value = String(count);
      return;
    }
    const limit = Math.max(1, Math.min(10, planLength || 1));
    randomMin.max = String(limit);
    randomMax.max = String(limit);
    let min = Number(randomMin.value) || 1;
    let max = Number(randomMax.value) || min;
    if (min < 1) min = 1;
    if (min > limit) min = limit;
    if (max < min) max = min;
    if (max > limit) max = limit;
    randomMin.value = String(min);
    randomMax.value = String(max);
  }

  function updateChallengeOptions() {
    const mode = $('input[name="mode"]:checked')?.value || "standard";
    const challenge = mode === "challenge";
    $("#challenge-options").hidden = !challenge;
    const completion = $("#alarm-completion").value;
    $("#target-row").hidden = !challenge || completion !== "count";
    const target = $("#alarm-target");
    const max = Math.max(1, selectedParticipantIds().length || 1);
    target.max = String(max);
    if (Number(target.value) > max) target.value = String(max);

    const count = Math.max(1, Math.min(10, Number($("#alarm-challenge-count").value) || 1));
    const randomOrder = $("#alarm-challenge-order").value === "random";
    $("#random-range-field").hidden = !randomOrder;
    const countField = $("#challenge-count-field");
    if (countField) countField.hidden = randomOrder;
    const single = !randomOrder && count <= 1;
    $("#single-challenge-type-field").hidden = !single;
    $("#challenge-plan-wrap").hidden = single;
    const addButton = $("#challenge-plan-add");
    if (addButton) addButton.hidden = !randomOrder;
    const addAllButton = $("#challenge-plan-add-all");
    if (addAllButton) addAllButton.hidden = !randomOrder;
    const planTitle = $("#challenge-plan-title");
    const planHint = $("#challenge-plan-hint");
    if (planTitle) planTitle.textContent = randomOrder ? "Challenge pool" : "Challenge order";
    if (planHint) {
      planHint.textContent = randomOrder
        ? "Add every challenge that may be picked. Each person gets the random count above from this pool."
        : "Each selected person passes these challenges from top to bottom. Use ↑ / ↓ to reorder.";
    }
    if (single) {
      const desc = normalizePlanItem(S.challengePlan?.[0] || { type: $("#alarm-challenge-type").value || "math" });
      S.challengePlan = [desc];
      $("#alarm-challenge-type").value = descriptorToValue(desc);
      const host = $("#single-param-host");
      if (host) host.innerHTML = paramControlHtml(desc.type, descriptorParamValue(desc));
    } else {
      renderChallengePlan(count, randomOrder);
    }
    const plan = currentChallengePlan();
    const planLength = randomOrder ? plan.length : count;
    updateRandomLimits(planLength, count, randomOrder);

    const first = plan[0] || { type: "math" };
    const type = first.type || "math";
    const param = descriptorParamValue(first);
    const questions = S.data?.question_counts || {};
    const hint = $("#challenge-type-hint");
    if (randomOrder) {
      hint.textContent = `Each person gets ${count} random challenge${count === 1 ? "" : "s"} from the ${planLength}-entry pool below.`;
    } else if (count > 1) {
      hint.textContent = `A different challenge can be used for each of the ${count} steps.`;
    } else if (type === "text" || type === "choice" || type === "random_choice") {
      const poolKind = type === "random_choice" ? "choice" : type;
      const poolCount = Number(questions[poolKind] || 0);
      hint.textContent = poolCount
        ? (type === "random_choice"
          ? `A random sequence from ${poolCount} multiple-choice questions is shared by the session.`
          : `${poolCount} ${poolKind === "choice" ? "multiple-choice" : "text"} question${poolCount === 1 ? "" : "s"} available.`)
        : `No ${poolKind === "choice" ? "multiple-choice" : "text"} questions yet — add or import one in Challenges.`;
    } else if (type === "color") {
      hint.textContent = "Each person gets a target swatch and four colours to choose from.";
    } else if (type === "pattern") {
      hint.textContent = `Each person paints a ${param || 3}×${param || 3} target pattern.`;
    } else if (type === "hold") {
      hint.textContent = "Hold the on-screen button for five seconds.";
    } else if (type === "typing") {
      hint.textContent = "Type a generated phrase exactly. Copy and paste are disabled.";
    } else if (type === "dice") {
      hint.textContent = "Roll a die and match the target; the fifth try is guaranteed.";
    } else if (CHALLENGE_TYPE_HINT[type]) {
      const cfg = paramConfig(type);
      const suffix = cfg ? ` ${cfg.label}: ${param}.` : "";
      hint.textContent = CHALLENGE_TYPE_HINT[type] + suffix;
    } else {
      hint.textContent = "Arithmetic generated per person.";
    }
    updateParticipantCount();
    updateSlugPreview();
  }

  function renderAlarmMusicPool(selectedIds) {
    const host = $("#alarm-music-pool");
    if (!host) return;
    const selected = new Set((selectedIds || []).map(Number));
    const tracks = S.data?.music || [];
    host.innerHTML = tracks.length
      ? tracks.map((track) => `
        <label class="pick-user${selected.has(track.id) ? " checked" : ""}">
          <input type="checkbox" value="${track.id}"${selected.has(track.id) ? " checked" : ""}>
          <span>${esc(track.name)}</span>
        </label>`).join("")
      : `<span class="picker-empty">No uploaded music yet.</span>`;
  }

  function selectedAlarmMusicPool() {
    return $$("#alarm-music-pool input:checked").map((input) => Number(input.value));
  }

  function updateAlarmMusicMode() {
    const random = Boolean($("#alarm-music-random")?.checked);
    const host = $("#alarm-music-pool");
    if (host) host.hidden = !random;
    const select = $("#alarm-music");
    if (select) select.disabled = random;
  }

  function openAlarmDialog(alarm) {
    S.editor = alarm ? alarm.id : null;
    const dialog = $("#alarm-dialog");
    $("#alarm-dialog-title").textContent = alarm ? "Edit alarm" : "New alarm";
    $("#alarm-label").value = alarm ? alarm.label : "Wake up";
    $("#alarm-time").value = alarm ? alarm.time : "07:00";
    $("#alarm-once").value = alarm?.once_date || "";
    $("#alarm-challenge-count").value = String(alarm?.challenge_count || 1);
    $("#alarm-challenge-order").value = alarm?.challenge_order || "fixed";
    $("#alarm-random-min").value = String(alarm?.challenge_random_min || 1);
    $("#alarm-random-max").value = String(alarm?.challenge_random_max || alarm?.challenge_count || 1);
    $("#alarm-snooze").value = alarm?.snooze_minutes ?? 9;
    $("#alarm-max-snooze").value = alarm?.max_snoozes ?? 2;
    $("#alarm-max-ring").value = alarm?.max_ring_minutes ?? 15;
    $("#alarm-enabled").checked = alarm ? alarm.enabled : true;
    $("#alarm-error").textContent = "";
    $("#alarm-delete").hidden = !alarm;
    $("#alarm-completion").value = alarm?.completion_mode || "all";
    $("#alarm-target").value = alarm?.target_count || 1;
    const count = Number(alarm?.challenge_count || 1);
    const randomOrder = (alarm?.challenge_order || "fixed") === "random";
    const savedPlan = Array.isArray(alarm?.challenge_plan) && alarm.challenge_plan.length
      ? alarm.challenge_plan.map((item) => normalizePlanItem(item))
      : Array.from({ length: randomOrder ? 1 : count }, () => normalizePlanItem({
        type: alarm?.challenge_type || "math",
      }));
    S.challengePlan = randomOrder ? savedPlan : savedPlan.slice(0, count);
    ensureChallengePlan(count, randomOrder);
    $("#alarm-challenge-type").value = descriptorToValue(S.challengePlan[0]);
    $("#alarm-finish-beep").checked = Boolean(alarm?.finish_beep);
    $("#alarm-muted").checked = Boolean(alarm?.muted);
    $("#alarm-slug").value = alarm?.slug || randomSlug();

    const days = new Set(alarm ? alarm.days : [1, 2, 3, 4, 5]);
    $$("#day-picker .day").forEach((btn) => {
      btn.classList.toggle("on", days.has(Number(btn.dataset.day)));
    });
    const mode = alarm ? alarm.mode : "standard";
    $$('input[name="mode"]').forEach((input) => { input.checked = input.value === mode; });

    const selected = alarm
      ? alarm.participant_ids
      : (S.data?.users || []).filter((u) => u.active).slice(0, 6).map((u) => u.id);
    renderParticipantPicker(selected);

    $("#alarm-music").innerHTML = '<option value="">Built-in beep</option>' +
      (S.data?.music || []).map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join("");
    $("#alarm-music").value = alarm?.music_id ? String(alarm.music_id) : "";
    $("#alarm-music-random").checked = Boolean(alarm?.music_random);
    renderAlarmMusicPool(alarm?.music_ids || []);
    updateAlarmMusicMode();

    updateChallengeOptions();
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    setTimeout(() => $("#alarm-label").focus(), 40);
  }

  function closeAlarmDialog() {
    const dialog = $("#alarm-dialog");
    if (dialog.open) dialog.close();
    else dialog.removeAttribute("open");
  }

  async function saveAlarm(event) {
    event.preventDefault();
    const error = $("#alarm-error");
    error.textContent = "";
    const label = $("#alarm-label").value.trim();
    const time = $("#alarm-time").value;
    const once = $("#alarm-once").value;
    const days = $$("#day-picker .day.on").map((b) => Number(b.dataset.day));
    const mode = $('input[name="mode"]:checked')?.value || "standard";
    const participants = mode === "challenge" ? selectedParticipantIds() : [];
    if (!label) { error.textContent = "Give the alarm a label."; return; }
    if (!/^\d{2}:\d{2}$/.test(time)) { error.textContent = "Pick a time."; return; }
    if (days.length && once) { error.textContent = "Choose repeat days or a one-time date, not both."; return; }
    if (!days.length && !once) { error.textContent = "Pick at least one weekday, or a one-time date."; return; }
    if (mode === "challenge") {
      if (!participants.length) { error.textContent = "Select at least one user."; return; }
      if (participants.length > (S.data?.limits?.max_alarm_users || 6)) {
        error.textContent = "An alarm can select at most six users.";
        return;
      }
      const challengeCount = Number($("#alarm-challenge-count").value);
      if (!Number.isInteger(challengeCount) || challengeCount < 1 || challengeCount > 10) {
        error.textContent = "Challenges per person must be between 1 and 10.";
        return;
      }
      const randomOrder = $("#alarm-challenge-order").value === "random";
      const plan = currentChallengePlan();
      const rmin = Number($("#alarm-random-min").value);
      const rmax = Number($("#alarm-random-max").value);
      const poolLimit = Math.min(10, plan.length);
      if (
        randomOrder
        && (!Number.isInteger(rmin) || !Number.isInteger(rmax)
          || rmin < 1 || rmax < rmin || rmax > poolLimit)
      ) {
        error.textContent = "Random range must be within 1 and the challenge pool.";
        return;
      }
    }
    const completionMode = $("#alarm-completion").value;
    const target = Number($("#alarm-target").value) || 1;
    if (mode === "challenge" && completionMode === "count" && (target < 1 || target > participants.length)) {
      error.textContent = "The finish target must be between 1 and the number of selected users.";
      return;
    }
    const slug = $("#alarm-slug").value.trim().toLowerCase();
    if (slug && !/^[a-z0-9][a-z0-9_-]{2,39}$/.test(slug)) {
      error.textContent = "Shortlink must be 3-40 characters: a-z, 0-9, - or _.";
      return;
    }
    const musicRandom = Boolean($("#alarm-music-random").checked);
    const musicIds = selectedAlarmMusicPool();
    if (musicRandom && !musicIds.length) {
      error.textContent = "Select at least one track for random music.";
      return;
    }
    const finalPlan = mode === "challenge" ? currentChallengePlan() : [];
    const payload = {
      label,
      time,
      days,
      once_date: once || null,
      enabled: $("#alarm-enabled").checked,
      mode,
      challenge_count: Number($("#alarm-challenge-count").value),
      snooze_minutes: Number($("#alarm-snooze").value) || 9,
      max_snoozes: Number($("#alarm-max-snooze").value) || 0,
      max_ring_minutes: Number($("#alarm-max-ring").value) || 15,
      participants,
      completion_mode: completionMode,
      target_count: completionMode === "count" ? target : 1,
      challenge_type: finalPlan[0]?.type || "math",
      challenge_plan: finalPlan,
      challenge_order: $("#alarm-challenge-order").value,
      challenge_random_min: Number($("#alarm-random-min").value) || 1,
      challenge_random_max: Number($("#alarm-random-max").value) || 1,
      finish_beep: $("#alarm-finish-beep").checked,
      muted: $("#alarm-muted").checked,
      music_id: musicRandom
        ? null
        : ($("#alarm-music").value ? Number($("#alarm-music").value) : null),
      music_random: musicRandom,
      music_ids: musicRandom ? musicIds : [],
      slug,
    };
    const save = $("#alarm-save");
    const wasEditing = Boolean(S.editor);
    save.disabled = true;
    save.textContent = "Saving…";
    try {
      const result = wasEditing
        ? await api(`/api/alarms/${S.editor}`, { method: "PUT", body: payload })
        : await api("/api/alarms", { method: "POST", body: payload });
      closeAlarmDialog();
      await refresh();
      toast(wasEditing ? "Alarm updated" : "Alarm created");
      if (!wasEditing && mode === "challenge" && result?.alarm?.slug) {
        openLinkDialog(result.alarm);
      }
    } catch (err) {
      error.textContent = err.message;
    } finally {
      save.disabled = false;
      save.textContent = "Save alarm";
    }
  }

  async function deleteAlarm() {
    if (!S.editor) return;
    const ok = await confirmAction({
      title: "Delete this alarm?",
      text: "The schedule is removed. Past rings stay in the history.",
      confirmLabel: "Delete",
    });
    if (!ok) return;
    try {
      await api(`/api/alarms/${S.editor}`, { method: "DELETE" });
      closeAlarmDialog();
      await refresh();
      toast("Alarm deleted");
    } catch (err) { toast(err.message, "error"); }
  }

  // ----------------------------------------------------------------- users
  function renderUsers(data) {
    const sig = sigOf(data.users) + data.limits.max_users;
    if (S.sig.users === sig) return;
    const host = $("#users");
    if (host.contains(document.activeElement)) return; // don't clobber an in-progress rename
    S.sig.users = sig;

    const max = data.limits.max_users;
    const active = data.users.filter((u) => u.active).length;
    $("#user-count").textContent = `${data.users.length} users · ${active} active`;
    $("#user-limit").textContent = data.users.length >= max
      ? `The server limit is ${max} users. Delete someone to add another.`
      : `No six-person limit here. Each alarm can still select at most ${data.limits.max_alarm_users} users.`;
    $("#add-user-name").disabled = data.users.length >= max;
    $("#add-user-btn").disabled = data.users.length >= max;

    host.innerHTML = data.users.map((user) => `
      <li class="user-row${user.active ? "" : " paused"}" data-id="${user.id}">
        <span class="avatar">${esc(Array.from(user.name)[0] || "?")}</span>
        <input type="text" value="${esc(user.name)}" maxlength="30" aria-label="Name for ${esc(user.name)}">
        <span class="badge ${user.active ? "on" : "off"}">${user.active ? "Active" : "Paused"}</span>
        <div class="user-actions">
          <button class="btn ghost tiny" type="button" data-action="save">Save</button>
          <button class="btn ghost tiny" type="button" data-action="toggle">${user.active ? "Pause" : "Resume"}</button>
          <button class="btn danger tiny" type="button" data-action="delete">Delete</button>
        </div>
      </li>`).join("");
  }

  async function addUser(event) {
    event.preventDefault();
    const input = $("#add-user-name");
    const name = input.value.trim();
    if (!name) return;
    try {
      await api("/api/users", { method: "POST", body: { name } });
      input.value = "";
      await refresh();
      toast(`${name} added`);
    } catch (err) { toast(err.message, "error"); }
  }

  async function userAction(button) {
    const row = button.closest(".user-row");
    const id = row?.dataset.id;
    if (!id) return;
    const action = button.dataset.action;
    try {
      if (action === "save") {
        const name = $("input", row).value.trim();
        if (!name) { toast("Name cannot be empty", "error"); return; }
        await api(`/api/users/${id}`, { method: "PUT", body: { name } });
        await refresh();
        toast("Name saved");
      } else if (action === "toggle") {
        const paused = row.classList.contains("paused");
        await api(`/api/users/${id}`, { method: "PUT", body: { active: paused } });
        await refresh();
        toast(paused ? "Person resumed" : "Person paused");
      } else if (action === "delete") {
        const name = $("input", row)?.value || "this person";
        const ok = await confirmAction({
          title: `Delete ${name}?`,
          text: "Their answers in past alarms stay in the history. Future challenge alarms will not ask them.",
          confirmLabel: "Delete",
        });
        if (!ok) return;
        await api(`/api/users/${id}`, { method: "DELETE" });
        await refresh();
        toast("Person deleted");
      }
    } catch (err) { toast(err.message, "error"); }
  }

  // ------------------------------------------------------------ questions
  function setMetaText(item) {
    const count = Number(item.question_count || 0);
    const kind = I18N()?.translate(item.kind === "choice" ? "Choice" : "Text") || (item.kind || "choice");
    return I18N()?.t("{n} questions · {type}", { n: count, type: kind })
      || `${count} questions · ${item.kind || "choice"}`;
  }

  function renderQuestions(data) {
    const questions = data.questions || [];
    const sets = data.question_sets || [];
    const counts = data.question_counts || {};
    const total = Number(counts.text || 0) + Number(counts.choice || 0);
    const sig = sigOf({ questions, sets, counts });
    $("#question-count").textContent =
      `${total} question${total === 1 ? "" : "s"} · ${sets.length} set${sets.length === 1 ? "" : "s"}`;
    $("#questions-empty").hidden = questions.length > 0;
    const setsEmpty = $("#question-sets-empty");
    if (setsEmpty) setsEmpty.hidden = sets.length > 0;
    if (S.sig.questions === sig) return;
    S.sig.questions = sig;
    const setsHost = $("#question-sets-list");
    if (setsHost) {
      setsHost.innerHTML = sets.map((item) => `
        <li class="music-item question-set-item" data-set-id="${item.id}">
          <div class="track-info">
            <div class="track-name">${esc(item.name)}</div>
            <div class="track-meta">${esc(setMetaText(item))}</div>
          </div>
          <div class="music-actions">
            <button class="btn ghost tiny" type="button" data-set-action="rename">Rename</button>
            <button class="btn danger tiny" type="button" data-set-action="delete">Delete</button>
          </div>
        </li>`).join("");
    }
    $("#questions-body").innerHTML = questions.map((q) => {
      const kind = q.kind === "choice"
        ? `<span class="badge warn">Choice</span>`
        : `<span class="badge">Text</span>`;
      const answer = q.kind === "choice"
        ? `${esc(q.answer)} <span class="muted small">(${(q.options || []).length} options)</span>`
        : esc(q.answer);
      return `
        <tr data-id="${q.id}">
          <td>${kind}</td>
          <td class="question-text">${esc(q.question)}</td>
          <td class="answer-text">${answer}</td>
          <td>
            <button class="btn ghost tiny" type="button" data-question-action="edit">Edit</button>
            <button class="btn danger tiny" type="button" data-question-action="delete">Delete</button>
          </td>
        </tr>`;
    }).join("");
  }

  function questionOptionInputs() {
    return $$("#question-option-list .option-input");
  }

  function updateQuestionOptionControls() {
    const count = questionOptionInputs().length;
    const add = $("#question-option-add");
    if (add) add.disabled = count >= 6;
    $$("#question-option-list [data-remove-option]").forEach((button) => {
      button.disabled = count <= 2;
    });
  }

  function renderQuestionOptions(options = []) {
    const values = options.length ? options : ["", ""];
    $("#question-option-list").innerHTML = values.map((value, index) => `
      <div class="option-editor-row" data-option-index="${index}">
        <span class="option-letter">${String.fromCharCode(65 + index)}</span>
        <input class="option-input" maxlength="80" value="${esc(value)}" placeholder="Option ${index + 1}" autocomplete="off">
        <button class="btn danger tiny" type="button" data-remove-option>Remove</button>
      </div>`).join("");
    updateQuestionOptionControls();
  }

  function addQuestionOption() {
    const inputs = questionOptionInputs();
    if (inputs.length >= 6) return;
    const values = inputs.map((input) => input.value);
    values.push("");
    renderQuestionOptions(values);
    questionOptionInputs()[questionOptionInputs().length - 1]?.focus();
  }

  function removeQuestionOption(button) {
    const row = button.closest("[data-option-index]");
    if (!row || questionOptionInputs().length <= 2) return;
    row.remove();
    $$("#question-option-list [data-option-index]").forEach((item, index) => {
      item.dataset.optionIndex = String(index);
      const letter = item.querySelector(".option-letter");
      if (letter) letter.textContent = String.fromCharCode(65 + index);
    });
    updateQuestionOptionControls();
  }

  function currentQuestionOptions() {
    return questionOptionInputs().map((input) => input.value.trim());
  }

  function updateQuestionKind() {
    const choice = $("#question-kind").value === "choice";
    $("#choice-options-field").hidden = !choice;
    if (choice && !questionOptionInputs().length) renderQuestionOptions([]);
    $("#answer-label").textContent = choice ? "Correct answer" : "Answer";
    $("#answer-hint").textContent = choice
      ? "Must exactly match one of the options above."
      : "Text answers ignore case and extra spaces.";
  }

  function resetQuestionForm() {
    S.questionEditId = null;
    $("#question-id").value = "";
    $("#question-kind").value = "text";
    $("#question-text").value = "";
    renderQuestionOptions([]);
    $("#question-answer").value = "";
    $("#question-error").textContent = "";
    $("#question-save").textContent = "Add question";
    $("#question-cancel").hidden = true;
    updateQuestionKind();
  }

  async function saveQuestion(event) {
    event.preventDefault();
    const error = $("#question-error");
    error.textContent = "";
    const kind = $("#question-kind").value;
    const question = $("#question-text").value.trim();
    const answer = $("#question-answer").value.trim();
    const options = currentQuestionOptions();
    if (!question || !answer) { error.textContent = "A question and an answer are required."; return; }
    if (kind === "choice") {
      if (options.length < 2 || options.length > 6 || options.some((option) => !option)) {
        error.textContent = "Multiple choice needs 2–6 non-empty options.";
        return;
      }
      if (new Set(options.map((option) => option.toLowerCase())).size !== options.length) {
        error.textContent = "Multiple-choice options must be unique.";
        return;
      }
      if (!options.includes(answer)) {
        error.textContent = "The correct answer must exactly match one option.";
        return;
      }
    }
    const payload = { question, answer, kind, options: kind === "choice" ? options : [] };
    const button = $("#question-save");
    button.disabled = true;
    try {
      if (S.questionEditId) {
        await api(`/api/questions/${S.questionEditId}`, { method: "PUT", body: payload });
        toast("Question updated");
      } else {
        await api("/api/questions", { method: "POST", body: payload });
        toast("Question added");
      }
      resetQuestionForm();
      await refresh();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      button.disabled = false;
    }
  }

  const PREVIEW_TYPES = [
    ["math", "Generated maths"], ["text", "Text question"],
    ["choice", "Multiple choice"],
    ["color", "Colour match"], ["pattern", "Pattern paint"],
    ["hold", "Button hold"], ["typing", "Typing test"], ["dice", "Roll dice"],
    ["game2048", "2048"], ["snake", "Snake"], ["whac", "Whac-A-Mole"],
    ["dino", "Dino run"], ["simon", "Simon Says"], ["tileflip", "Tile flip"],
    ["stroop", "Stroop test"], ["schulte", "Schulte grid"],
    ["lightsout", "Lights Out"], ["minisudoku", "Mini Sudoku"],
    ["slidepuzzle", "Sliding puzzle"], ["breakout", "Brick breaker"],
    ["flappy", "Flappy tap"], ["sortbars", "Sort bars"],
    ["rhythm", "Rhythm tap"], ["sliders", "Slider mix"],
  ];

  function renderChallengePreviews() {
    const host = $("#challenge-preview-list");
    if (!host || host.childElementCount) return;
    host.innerHTML = PREVIEW_TYPES.map(([type, label]) => `
      <div class="preview-row">
        <span class="preview-label">${label}</span>
        ${paramConfig(type) ? paramControlHtml(type, defaultParam(type)) : ""}
        <button class="btn ghost tiny" type="button" data-preview-type="${type}">Play</button>
      </div>`).join("");
  }

  async function playChallengePreview(type, param) {
    const win = window.open("about:blank", "_blank");
    try {
      const body = { type };
      if (paramConfig(type) && Number.isFinite(Number(param))) {
        body.param = Number(param);
      }
      const data = await api("/api/challenges/preview", {
        method: "POST", body,
      });
      if (win) {
        win.opener = null;
        win.location.href = data.url;
      } else {
        window.location.href = data.url;
      }
    } catch (err) {
      if (win) win.close();
      toast(err.message, "error");
    }
  }

  async function importQuestions(event) {
    event.preventDefault();
    const input = $("#question-csv");
    const error = $("#question-import-error");
    error.textContent = "";
    const file = input.files?.[0];
    if (!file) { error.textContent = "Choose a CSV file."; return; }
    if (file.size > 8 * 1024 * 1024) {
      error.textContent = "That CSV is too large.";
      return;
    }
    const button = $("#question-import");
    button.disabled = true;
    button.textContent = "Importing…";
    try {
      const csv = await file.text();
      const nameInput = $("#question-set-name");
      const setName = (nameInput?.value || "").trim()
        || file.name.replace(/\.[^.]+$/, "");
      const data = await api("/api/questions/import", {
        method: "POST", body: { csv, name: setName },
      });
      input.value = "";
      if (nameInput) nameInput.value = "";
      await refresh();
      toast(`${data.imported} question${data.imported === 1 ? "" : "s"} imported into ${data.question_set?.name || "a set"}`);
    } catch (err) {
      error.textContent = err.message;
    } finally {
      button.disabled = false;
      button.textContent = "Import question set";
    }
  }

  async function questionSetAction(button) {
    const row = button.closest("[data-set-id]");
    const id = Number(row?.dataset.setId);
    if (!id) return;
    const item = (S.data?.question_sets || []).find((entry) => entry.id === id);
    if (!item) return;
    if (button.dataset.setAction === "rename") {
      const name = window.prompt("Question set name:", item.name);
      if (!name || !name.trim()) return;
      try {
        await api(`/api/question-sets/${id}`, {
          method: "PUT", body: { name: name.trim() },
        });
        await refresh();
        toast("Set renamed");
      } catch (err) { toast(err.message, "error"); }
      return;
    }
    if (button.dataset.setAction === "delete") {
      const ok = await confirmAction({
        title: `Delete “${item.name}”?`,
        text: `${item.question_count || 0} questions in this set will be removed. This cannot be undone.`,
        confirmLabel: "Delete set",
      });
      if (!ok) return;
      try {
        await api(`/api/question-sets/${id}`, { method: "DELETE" });
        await refresh();
        toast("Question set deleted");
      } catch (err) { toast(err.message, "error"); }
    }
  }

  async function questionAction(button) {
    const row = button.closest("tr");
    const id = Number(row?.dataset.id);
    if (!id) return;
    const item = (S.data?.questions || []).find((q) => q.id === id);
    if (!item) return;
    if (button.dataset.questionAction === "edit") {
      S.questionEditId = id;
      $("#question-id").value = String(id);
      $("#question-kind").value = item.kind || "text";
      $("#question-text").value = item.question;
      renderQuestionOptions(item.options || []);
      $("#question-answer").value = item.answer;
      $("#question-save").textContent = "Save question";
      $("#question-cancel").hidden = false;
      updateQuestionKind();
      $("#question-text").focus();
      return;
    }
    if (button.dataset.questionAction === "delete") {
      const ok = await confirmAction({
        title: "Delete this question?",
        text: "Alarms already using custom questions pick a new one when they ring. This cannot be undone.",
        confirmLabel: "Delete",
      });
      if (!ok) return;
      try {
        await api(`/api/questions/${id}`, { method: "DELETE" });
        await refresh();
        toast("Question deleted");
      } catch (err) { toast(err.message, "error"); }
    }
  }

  // ---------------------------------------------------------------- music
  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function renderMusic(data) {
    const tracks = data.music || [];
    const finishSounds = data.finish_sounds || [];
    const preview = data.music_preview || {};
    const finishId = data.settings?.finish_beep_sound_id || "";
    const sig = sigOf(tracks) + sigOf(finishSounds) + sigOf(preview) + String(finishId);
    $("#music-count").textContent = `${tracks.length} track${tracks.length === 1 ? "" : "s"}`;
    $("#music-empty").hidden = tracks.length > 0;
    const previewError = $("#music-preview-error");
    if (previewError) previewError.textContent = preview.error || "";
    if (S.sig.music === sig) return;
    S.sig.music = sig;
    const finishSelect = $("#finish-beep-music");
    if (finishSelect) {
      finishSelect.innerHTML = '<option value="">Built-in finish chime</option>' +
        finishSounds.map((sound) => `<option value="${sound.id}">${esc(sound.name)}</option>`).join("");
      finishSelect.value = String(finishId || "");
    }
    const soundsList = $("#finish-sounds-list");
    if (soundsList) {
      soundsList.innerHTML = finishSounds.map((sound) => `
        <li class="music-item" data-id="${sound.id}">
          <div class="track-info">
            <div class="track-name">${esc(sound.name)}</div>
            <div class="track-meta">${esc(formatBytes(sound.size))} · ${esc(sound.mime || "audio")}</div>
          </div>
          <audio controls preload="none" src="${esc(sound.file_url)}"></audio>
          <div class="music-actions">
            <button class="btn danger tiny" type="button" data-finish-sound-action="delete">Delete</button>
          </div>
        </li>`).join("");
    }
    const soundsEmpty = $("#finish-sounds-empty");
    if (soundsEmpty) soundsEmpty.hidden = finishSounds.length > 0;
    $("#music-list").innerHTML = tracks.map((track) => {
      const playing = Boolean(preview.playing && preview.music_id === track.id);
      return `
      <li class="music-item" data-id="${track.id}">
        <div class="track-info">
          <div class="track-name">${esc(track.name)}</div>
          <div class="track-meta">${esc(formatBytes(track.size))} · ${esc(track.mime || "audio")}</div>
        </div>
        <audio controls preload="none" src="${esc(track.file_url)}"></audio>
        <div class="music-actions">
          <button class="btn ghost tiny" type="button" data-music-action="test"${playing ? " disabled" : ""}>${playing ? "Playing…" : "Test on server"}</button>
          <button class="btn tiny" type="button" data-music-action="stop"${playing ? "" : " disabled"}>Stop</button>
          <button class="btn danger tiny" type="button" data-music-action="delete">Delete</button>
        </div>
      </li>`;
    }).join("");
  }

  async function uploadMusic(event) {
    event.preventDefault();
    const input = $("#music-file");
    const error = $("#music-error");
    error.textContent = "";
    const file = input.files?.[0];
    if (!file) { error.textContent = "Choose an audio file."; return; }
    if (file.size > (S.data?.limits?.max_music_bytes || 25 * 1024 * 1024)) {
      error.textContent = "That file is larger than 25 MB.";
      return;
    }
    const display = $("#music-name").value.trim();
    const button = $("#music-upload");
    button.disabled = true;
    button.textContent = "Uploading…";
    try {
      const url = `/api/music?name=${encodeURIComponent(file.name)}${display ? `&display=${encodeURIComponent(display)}` : ""}`;
      const res = await fetch(url, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": file.type || "application/octet-stream",
          "X-Unzzz-Csrf": "1",
        },
        body: file,
      });
      let data = null;
      try { data = await res.json(); } catch (_err) { /* noop */ }
      if (res.status === 401) { showAuth("login"); return; }
      if (!res.ok || !data?.ok) throw new Error(data?.error || "Upload failed");
      input.value = "";
      $("#music-name").value = "";
      await refresh();
      toast("Music uploaded");
    } catch (err) {
      error.textContent = err.message;
    } finally {
      button.disabled = false;
      button.textContent = "Upload music";
    }
  }

  async function uploadFinishSound(event) {
    event.preventDefault();
    const input = $("#finish-sound-file");
    const error = $("#finish-sound-error");
    error.textContent = "";
    const file = input.files?.[0];
    if (!file) { error.textContent = "Choose an audio file."; return; }
    if (file.size > 5 * 1024 * 1024) {
      error.textContent = "That finish sound is larger than 5 MB.";
      return;
    }
    const display = $("#finish-sound-name").value.trim();
    const button = $("#finish-sound-upload");
    button.disabled = true;
    button.textContent = "Uploading…";
    try {
      const url = `/api/finish-sounds?name=${encodeURIComponent(file.name)}${display ? `&display=${encodeURIComponent(display)}` : ""}`;
      const res = await fetch(url, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": file.type || "application/octet-stream",
          "X-Unzzz-Csrf": "1",
        },
        body: file,
      });
      let data = null;
      try { data = await res.json(); } catch (_err) { /* noop */ }
      if (res.status === 401) { showAuth("login"); return; }
      if (!res.ok || !data?.ok) throw new Error(data?.error || "Upload failed");
      input.value = "";
      $("#finish-sound-name").value = "";
      await refresh();
      toast("Finish sound uploaded");
    } catch (err) {
      error.textContent = err.message;
    } finally {
      button.disabled = false;
      button.textContent = "Upload finish sound";
    }
  }

  async function deleteFinishSound(id) {
    const sound = (S.data?.finish_sounds || []).find((item) => item.id === id);
    const ok = await confirmAction({
      title: `Delete ${sound ? sound.name : "this finish sound"}?`,
      text: "The sound file is removed from the server.",
      confirmLabel: "Delete",
    });
    if (!ok) return;
    try {
      await api(`/api/finish-sounds/${id}`, { method: "DELETE" });
      await refresh();
      toast("Finish sound deleted");
    } catch (err) { toast(err.message, "error"); }
  }

  async function testServerMusic(id) {
    try {
      await api(`/api/music/${id}/test`, { method: "POST", body: {} });
      await refresh();
      toast("Server test started");
    } catch (err) { toast(err.message, "error"); }
  }

  async function stopServerMusic(id) {
    try {
      await api(`/api/music/${id}/stop`, { method: "POST", body: {} });
      await refresh();
      toast("Server test stopped");
    } catch (err) { toast(err.message, "error"); }
  }

  async function deleteMusic(id) {
    const track = (S.data?.music || []).find((m) => m.id === id);
    const ok = await confirmAction({
      title: `Delete ${track ? track.name : "this track"}?`,
      text: "The file is removed from the server. Alarms using it must be changed first.",
      confirmLabel: "Delete",
    });
    if (!ok) return;
    try {
      await api(`/api/music/${id}`, { method: "DELETE" });
      await refresh();
      toast("Music deleted");
    } catch (err) { toast(err.message, "error"); }
  }

  // ------------------------------------------------------------------ links
  function linkExpiryText(ts) {
    return ts ? fmtDateTime(ts) : "No expiry";
  }

  function renderLinks(data) {
    const links = data.links || [];
    const sig = sigOf(links);
    $("#links-count").textContent = `${links.length} link${links.length === 1 ? "" : "s"}`;
    $("#links-empty").hidden = links.length > 0;
    $("#all-link-row").hidden = links.some((item) => item.kind === "all");
    if (S.sig.links === sig) return;
    S.sig.links = sig;
    $("#links-list").innerHTML = links.map((item) => `
      <li class="link-item" data-link-kind="${esc(item.kind)}"${item.id != null ? ` data-link-id="${item.id}"` : ""}>
        <div class="link-info">
          <div class="link-title">${esc(item.label)} <span class="badge">${esc(item.mode === "all" ? "All-in-one" : item.mode)}</span></div>
          <div class="link-url">${esc(item.url)}</div>
          <div class="link-meta">Expires: ${esc(linkExpiryText(item.expires_at))}</div>
        </div>
        <div class="link-actions">
          <button class="btn ghost tiny" type="button" data-link-action="edit">Modify</button>
          <button class="btn ghost tiny" type="button" data-link-action="qr">QR</button>
          <a class="btn tiny" href="${esc(item.url)}" target="_blank" rel="noopener">Open link</a>
        </div>
      </li>`).join("");
  }

  function localInput(ts) {
    if (!ts) return "";
    const d = new Date(ts * 1000);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function openLinkEditor(kind, id) {
    const item = (S.data?.links || []).find(
      (entry) => entry.kind === kind && (id == null || entry.id === id)
    );
    S.linkEdit = { kind, id: id ?? null, exists: Boolean(item) };
    $("#link-edit-kind").value = kind;
    $("#link-edit-id").value = id ?? "";
    $("#link-edit-title").textContent = item ? `Edit ${item.label}` : "Create all-in-one link";
    $("#link-edit-target").textContent = item ? item.url : "A shortcut that opens the most recent alarm challenge.";
    $("#link-edit-slug").value = item?.slug || "all";
    $("#link-edit-expiry").value = localInput(item?.expires_at);
    $("#link-edit-delete").hidden = kind !== "all" || !item;
    $("#link-edit-error").textContent = "";
    const dialog = $("#link-edit-dialog");
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  }

  function closeLinkEditor() {
    const dialog = $("#link-edit-dialog");
    if (dialog.open) dialog.close();
    else dialog.removeAttribute("open");
  }

  async function saveLinkEditor(event) {
    event.preventDefault();
    const error = $("#link-edit-error");
    error.textContent = "";
    const edit = S.linkEdit;
    if (!edit) return;
    const slug = $("#link-edit-slug").value.trim().toLowerCase();
    const expiryValue = $("#link-edit-expiry").value;
    const expires = expiryValue ? new Date(expiryValue).getTime() / 1000 : null;
    try {
      if (edit.kind === "all") {
        if (!edit.exists) {
          await api("/api/links/all", { method: "POST", body: { slug, expires_at: expires } });
        } else {
          await api("/api/links/all", { method: "PUT", body: { slug, expires_at: expires } });
        }
      } else {
        await api(`/api/links/alarm/${edit.id}`, { method: "PUT", body: { slug, expires_at: expires } });
      }
      closeLinkEditor();
      await refresh();
      toast("Link saved");
    } catch (err) {
      error.textContent = err.message;
    }
  }

  async function deleteAllLink() {
    const edit = S.linkEdit;
    if (!edit || edit.kind !== "all" || !edit.exists) return;
    try {
      await api("/api/links/all", { method: "DELETE", body: {} });
      closeLinkEditor();
      await refresh();
      toast("All-in-one link deleted");
    } catch (err) {
      const error = $("#link-edit-error");
      if (error) error.textContent = err.message;
    }
  }

  async function linkAction(button) {
    const row = button.closest(".link-item");
    if (!row) return;
    const kind = row.dataset.linkKind;
    const id = row.dataset.linkId ? Number(row.dataset.linkId) : null;
    const item = (S.data?.links || []).find(
      (entry) => entry.kind === kind && (id == null || entry.id === id)
    );
    if (!item) return;
    if (button.dataset.linkAction === "edit") openLinkEditor(kind, id);
    else if (button.dataset.linkAction === "qr") openLinkDialog({
      label: item.label,
      slug: item.slug,
      link: item.url,
      qr_url: item.qr_url,
    });
  }

  // --------------------------------------------------------------- history
  const STATE_LABEL = {
    completed: ["Answered", "on"],
    stopped: ["Stopped", ""],
    expired: ["Timed out", "warn"],
    interrupted: ["Interrupted", "warn"],
    missed: ["Missed", "danger"],
    skipped: ["Skipped", "warn"],
    ringing: ["Ringing", "danger"],
    snoozed: ["Snoozed", "warn"],
  };

  function renderServiceLogs(data) {
    const logs = data.service_logs || [];
    const sig = sigOf(logs);
    if (S.sig.serviceLogs === sig) return;
    S.sig.serviceLogs = sig;
    const body = $("#service-logs-body");
    if (!body) return;
    body.innerHTML = logs.map((entry) => `
      <tr>
        <td class="history-time">${esc(fmtDateTime(entry.ts))}</td>
        <td><span class="badge ${entry.level === "error" ? "danger" : entry.level === "warn" ? "warn" : ""}">${esc(entry.level)}</span></td>
        <td data-i18n-skip>${esc(entry.message)}</td>
      </tr>`).join("");
    const empty = $("#service-logs-empty");
    if (empty) empty.hidden = logs.length > 0;
  }

  function renderHistory(data) {
    const sig = sigOf(data.history) + tz();
    if (S.sig.history === sig) return;
    S.sig.history = sig;
    const body = $("#history-body");
    body.innerHTML = data.history.map((event) => {
      const [label, cls] = STATE_LABEL[event.state] || [event.state, ""];
      const answers = event.total > 0 ? `${event.answered}/${event.total}` : "—";
      const when = fmtDateTime(event.fired_at);
      const reason = event.stop_reason ? `<div class="history-sub">${esc(event.stop_reason)}</div>` : "";
      return `
        <tr>
          <td class="history-time">${esc(when)}</td>
          <td><div class="history-label" data-i18n-skip>${esc(event.alarm_label)}</div>${reason}</td>
          <td><span class="badge ${event.mode === "challenge" ? "challenge" : ""}">${event.mode === "challenge" ? "Challenge" : "Standard"}</span></td>
          <td><span class="badge ${cls}">${esc(label)}</span></td>
          <td class="ratio">${esc(answers)}</td>
        </tr>`;
    }).join("");
    $("#history-empty").hidden = data.history.length > 0;
  }

  // -------------------------------------------------------------- settings
  function renderSettings(data) {
    if (!S.settingsLoaded) {
      $("#setting-timezone").value = data.settings.timezone;
      $("#setting-baseurl").value = data.settings.base_url;
      $("#setting-link-retention").value = String(data.settings.link_retention_minutes ?? 30);
      $("#setting-target-volume").value = String(data.volume?.target ?? 80);
      $("#about-version").textContent = data.version;
      $("#about-data").textContent = data.system.data_dir;
      const themeSelect = $("#setting-theme");
      if (themeSelect) themeSelect.value = data.settings.ui_theme || "green";
      S.settingsLoaded = true;
    }
    $("#audio-backend").textContent = data.audio.backend;
    $("#audio-status").textContent = data.audio.available ? "ready" : "not available";
    $("#audio-hint").textContent = data.audio.hint;
    const volume = data.volume || {};
    $("#current-volume").textContent = volume.current == null
      ? "Unavailable"
      : `${volume.current}%`;
    $("#volume-backend").textContent = volume.backend && volume.backend !== "none"
      ? volume.backend
      : "—";
    $("#volume-hint").textContent = volume.error || "";
    const testButton = $("#audio-test");
    // Keep the test button available even when the current selection looks
    // unsupported: the test result (and the exact player error) is more useful
    // than a disabled button.
    testButton.disabled = false;
    testButton.textContent = "Play test beep";
    const backendSelect = $("#setting-audio-backend");
    if (backendSelect && !S.audioBackendDirty) {
      backendSelect.value = data.settings.audio_backend || "auto";
    }
    const select = $("#setting-audio-device");
    if (S.devicesLoaded && !S.deviceDirty && select) {
      select.value = data.settings.audio_device || "";
    }
  }

  function selectedAudioBackend() {
    return $("#setting-audio-backend")?.value || S.data?.settings?.audio_backend || "auto";
  }

  function filterAudioDevices(devices, backend) {
    if (backend === "auto") return devices;
    return devices.filter(
      (device) => !device.value || device.value.startsWith(`${backend}:`)
    );
  }

  async function loadAudioDevices(force = false) {
    if (!S.data) return;
    if (S.devicesLoaded && !force) {
      const select = $("#setting-audio-device");
      if (select) select.value = S.deviceDirty ? select.value : (S.data.settings.audio_device || "");
      return;
    }
    try {
      const data = await api("/api/audio/devices");
      const select = $("#setting-audio-device");
      const backend = selectedAudioBackend();
      const current = S.deviceDirty ? select.value : (data.current || S.data.settings.audio_device || "");
      const devices = filterAudioDevices(data.devices || [], backend);
      if (current && !devices.some((d) => d.value === current)) {
        devices.unshift({ value: "", label: "System default" });
      }
      select.innerHTML = devices.map((d) => `<option value="${esc(d.value)}">${esc(d.label)}</option>`).join("");
      select.value = devices.some((d) => d.value === current) ? current : "";
      S.devicesLoaded = true;
      $("#device-hint").textContent = data.audio.hint;
    } catch (err) {
      toast(err.message, "error");
    }
  }

  async function saveAudioDevice(showToast = true) {
    if (!S.data) return false;
    const select = $("#setting-audio-device");
    if (!select) return false;
    try {
      await api("/api/settings", {
        method: "POST",
        body: {
          timezone: $("#setting-timezone").value.trim(),
          base_url: $("#setting-baseurl").value.trim(),
          audio_backend: selectedAudioBackend(),
          audio_device: select.value,
          link_retention_minutes: Number($("#setting-link-retention").value),
          target_volume: Number($("#setting-target-volume").value),
        },
      });
      S.settingsLoaded = false;
      S.devicesLoaded = false;
      S.deviceDirty = false;
      S.audioBackendDirty = false;
      await refresh();
      if (S.view === "settings") await loadAudioDevices();
      if (showToast) toast("Audio settings saved");
      return true;
    } catch (err) {
      toast(err.message, "error");
      return false;
    }
  }

  async function saveVolumeTarget(event) {
    event.preventDefault();
    const error = $("#settings-error");
    if (error) error.textContent = "";
    try {
      await api("/api/settings", {
        method: "POST",
        body: {
          timezone: $("#setting-timezone").value.trim(),
          base_url: $("#setting-baseurl").value.trim(),
          audio_backend: selectedAudioBackend(),
          audio_device: $("#setting-audio-device").value,
          link_retention_minutes: Number($("#setting-link-retention").value),
          target_volume: Number($("#setting-target-volume").value),
        },
      });
      S.settingsLoaded = false;
      S.devicesLoaded = false;
      S.deviceDirty = false;
      S.audioBackendDirty = false;
      await refresh();
      if (S.view === "settings") await loadAudioDevices();
      toast("Target volume saved");
    } catch (err) {
      if (error) error.textContent = err.message;
      toast(err.message, "error");
    }
  }

  async function refreshDevices() {
    S.devicesLoaded = false;
    await loadAudioDevices(true);
    toast("Device list refreshed");
  }

  async function downloadBackup() {
    const button = $("#backup-download");
    button.disabled = true;
    try {
      const res = await fetch("/api/backup", { headers: { Accept: "application/zip" } });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || "Could not create backup");
      }
      const blob = await res.blob();
      const disposition = res.headers.get("Content-Disposition") || "";
      const match = /filename="([^"]+)"/.exec(disposition);
      const name = match ? match[1] : "unzzz-backup.zip";
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast("Backup downloaded");
    } catch (err) {
      toast(err.message, "error");
    } finally {
      button.disabled = false;
    }
  }

  async function restoreBackup() {
    const input = $("#restore-file");
    const hint = $("#restore-hint");
    const file = input?.files?.[0];
    if (!file) {
      hint.textContent = "Choose a backup ZIP first.";
      return;
    }
    const ok = await confirmAction({
      title: "Restore this backup?",
      text: "The current database and music will be replaced on the next service start. A safety copy is kept on disk.",
      confirmLabel: "Stage restore",
    });
    if (!ok) return;
    hint.textContent = "Uploading…";
    try {
      const res = await fetch("/api/restore", {
        method: "POST",
        headers: {
          "Content-Type": "application/zip",
          Accept: "application/json",
          "X-Unzzz-Csrf": "1",
        },
        body: file,
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) {
        throw new Error(body?.error || "Could not stage restore");
      }
      input.value = "";
      hint.textContent = "Backup staged. Restart unzzz to apply it.";
      toast("Restore staged — restart the service");
    } catch (err) {
      hint.textContent = err.message;
      toast(err.message, "error");
    }
  }

  async function saveFinishBeep() {
    const select = $("#finish-beep-music");
    if (!select) return;
    try {
      await api("/api/finish-sounds/select", {
        method: "POST",
        body: { sound_id: select.value ? Number(select.value) : null },
      });
      S.settingsLoaded = false;
      await refresh();
      toast("Finish beep saved");
    } catch (err) {
      toast(err.message, "error");
    }
  }

  function renderAudioWarning() {
    const audio = S.data?.audio;
    const el = $("#audio-warning");
    if (!audio) { el.hidden = true; return; }
    if (!audio.available) {
      el.hidden = false;
      el.textContent = `No sound output: ${audio.hint}`;
    } else if (audio.last_error) {
      el.hidden = false;
      el.textContent = `Audio problem: ${audio.last_error}`;
    } else {
      el.hidden = true;
    }
  }

  async function saveTheme(event) {
    if (event) event.preventDefault();
    const error = $("#settings-error");
    if (error) error.textContent = "";
    try {
      await api("/api/settings", {
        method: "POST",
        body: {
          timezone: $("#setting-timezone").value.trim(),
          base_url: $("#setting-baseurl").value.trim(),
          audio_backend: selectedAudioBackend(),
          audio_device: $("#setting-audio-device").value,
          link_retention_minutes: Number($("#setting-link-retention").value),
          target_volume: Number($("#setting-target-volume").value),
          ui_theme: $("#setting-theme").value,
        },
      });
      S.settingsLoaded = false;
      await refresh();
      toast("Theme saved");
    } catch (err) {
      if (error) error.textContent = err.message;
      toast(err.message, "error");
    }
  }

  async function testFinishBeep() {
    const select = $("#finish-beep-music");
    if (!select) return;
    const button = $("#finish-beep-test");
    if (button) { button.disabled = true; button.textContent = "Playing…"; }
    try {
      await api("/api/finish-sounds/test", {
        method: "POST",
        body: { sound_id: select.value ? Number(select.value) : null },
      });
      toast("Finish beep played");
    } catch (err) {
      toast(err.message, "error");
    } finally {
      if (button) { button.disabled = false; button.textContent = "Test on server"; }
    }
  }

  async function saveSettings(event) {
    event.preventDefault();
    const error = $("#settings-error");
    error.textContent = "";
    try {
      await api("/api/settings", {
        method: "POST",
        body: {
          timezone: $("#setting-timezone").value.trim(),
          base_url: $("#setting-baseurl").value.trim(),
          audio_backend: selectedAudioBackend(),
          audio_device: $("#setting-audio-device").value,
          link_retention_minutes: Number($("#setting-link-retention").value),
          target_volume: Number($("#setting-target-volume").value),
          ...(document.querySelector("#setting-theme")
            ? { ui_theme: $("#setting-theme").value } : {}),
        },
      });
      S.settingsLoaded = false;
      S.devicesLoaded = false;
      S.deviceDirty = false;
      S.audioBackendDirty = false;
      await refresh();
      if (S.view === "settings") await loadAudioDevices();
      toast("Settings saved");
    } catch (err) { error.textContent = err.message; }
  }

  async function testAudio() {
    const btn = $("#audio-test");
    const select = $("#setting-audio-device");
    // The device select is saved on change, but make the test itself robust
    // against a selection made a moment ago (or a failed autosave).
    const backendChanged = S.data
      && selectedAudioBackend() !== (S.data.settings.audio_backend || "auto");
    if (select && S.data && (backendChanged || select.value !== (S.data.settings.audio_device || ""))) {
      if (!(await saveAudioDevice(false))) return;
    }
    btn.disabled = true;
    btn.textContent = "Playing…";
    try {
      await api("/api/audio/test", { method: "POST", body: {} });
      toast("Test beep played");
    } catch (err) {
      toast(err.message, "error");
      const hint = $("#audio-hint");
      if (hint) hint.textContent = err.message;
      const status = $("#audio-status");
      if (status) status.textContent = "error";
    } finally {
      btn.disabled = false;
      btn.textContent = "Play test beep";
      await refresh();
    }
  }

  async function changePassword(event) {
    event.preventDefault();
    const error = $("#pw-error");
    error.textContent = "";
    const current = $("#pw-current").value;
    const next = $("#pw-new").value;
    const again = $("#pw-new2").value;
    if (next !== again) { error.textContent = "New passwords do not match."; return; }
    try {
      await api("/api/password", { method: "POST", body: { current, new: next } });
      $("#pw-current").value = $("#pw-new").value = $("#pw-new2").value = "";
      toast("Password changed");
    } catch (err) { error.textContent = err.message; }
  }

  // ------------------------------------------------------------------ ring
  function renderRingDock(data) {
    const dock = $("#ring-dock");
    const events = data.active_events;
    document.body.classList.toggle("ringing", events.length > 0);
    const sig = sigOf(events.map((e) => [
      e.id, e.state, e.answered, e.total, e.snooze_count, e.snooze_allowed,
      e.completion_mode, e.target_count, e.alarm_slug,
      e.challenges.map((c) => [c.user_name, c.answered, c.url]),
    ]));
    if (S.sig.ring === sig) return;
    S.sig.ring = sig;
    if (!events.length) {
      dock.hidden = true;
      dock.innerHTML = "";
      return;
    }
    dock.hidden = false;

    const header = `
      <div class="ring-top">
        <span class="ring-pulse"></span>
        <div>
          <div class="ring-title">${events.some((e) => e.state === "ringing") ? "Alarm ringing" : "Alarm snoozed"}</div>
          <div class="ring-meta">${esc(data.timezone)} · stop it before it gives up</div>
        </div>
        <span class="spacer"></span>
        ${events[0].state === "ringing" ? `<span class="ring-elapsed" data-ts="${events[0].fired_at}">0s</span>` : ""}
      </div>`;

    const blocks = events.map((event) => {
      const challenge = event.mode === "challenge";
      const people = event.challenges || [];
      const target = event.completion_mode === "count"
        ? Math.min(event.target_count || 1, event.total || 1)
        : (event.total || 0);
      const progressPct = target ? Math.min(100, Math.round((event.answered / target) * 100)) : 0;
      const progressLabel = event.completion_mode === "count"
        ? `${event.answered}/${target} needed · ${event.total} selected`
        : `${event.answered}/${event.total} answered`;
      const canSnooze = event.snooze_allowed !== undefined
        ? event.snooze_allowed
        : (!challenge || event.total <= 1);
      const links = challenge
        ? `<div class="person-links">${people.map((p) => p.answered
            ? `<span class="person-link answered"><span class="who">${esc(p.user_name)}</span><span class="mini">✓ answered</span></span>`
            : `<span class="person-link"><span class="who">${esc(p.user_name)}</span>
                 <a class="mini open" href="${esc(p.url)}" target="_blank" rel="noopener">Open</a>
                 <button class="mini" type="button" data-action="copy" data-url="${esc(p.url)}">Copy</button></span>`
          ).join("")}
          ${people.some((p) => !p.answered) ? `<button class="mini" type="button" data-action="copyall" data-id="${event.id}">Copy all</button>` : ""}
          </div>`
        : "";

      const actions = [];
      if (event.alarm_slug) {
        actions.push(`<button class="btn ghost" type="button" data-action="qr" data-id="${event.id}">Link &amp; QR</button>`);
      }
      if (event.state === "ringing") {
        const snoozesLeft = event.max_snoozes - event.snooze_count;
        if (canSnooze && snoozesLeft > 0) {
          actions.push(`<button class="btn ghost" type="button" data-action="snooze" data-id="${event.id}">Snooze ${event.snooze_minutes} min (${snoozesLeft} left)</button>`);
        }
        if (challenge) {
          actions.push(`<button class="btn danger" type="button" data-action="force" data-id="${event.id}">Emergency stop</button>`);
        }
      } else if (event.state === "snoozed") {
        actions.push(`<span class="ring-waiting">Rings again ${event.snooze_until ? "at " + fmtHM(event.snooze_until) : "soon"}</span>`);
        if (challenge) {
          actions.push(`<button class="btn ghost" type="button" data-action="stop" data-id="${event.id}">Cancel snooze</button>`);
        }
      }

      const finishNote = event.total === 1
        ? "This single-user challenge can be answered or snoozed from this panel."
        : (event.completion_mode === "count"
          ? `The sound stops after ${target} correct ${target === 1 ? "answer" : "answers"}; ${event.total} users are selected.`
          : "All selected users must answer; the sound stops when the last one does.");
      return `
        <div class="ring-event">
          <div class="ring-event-head">
            <span class="badge ${challenge ? "challenge" : ""}">${challenge ? "Challenge" : "Standard"}</span>
            <span class="ring-title" data-i18n-skip>${esc(event.alarm_label)}</span>
            <span class="ring-meta">fired ${fmtHM(event.fired_at)}${event.ends_at ? ` · gives up ${fmtHM(event.ends_at)}` : ""}${event.music_name ? ` · ${esc(event.music_name)}` : ""}</span>
          </div>
          ${challenge ? `
            <div class="ring-progress">
              <div class="progress"><span class="progress-fill" data-progress="${progressPct}"></span></div>
              <span class="ring-progress-text">${progressLabel}</span>
            </div>
            ${links}
            ${event.answered < target ? `<div class="ring-waiting">Each person opens their own shortlink and answers the question. ${esc(finishNote)}</div>` : ""}
          ` : `<div class="ring-waiting">Open the alarm link and hold the stop button${canSnooze ? "; snooze is also available here" : ""}.</div>`}
          <div class="ring-actions">${actions.join("")}</div>
        </div>`;
    }).join("");

    dock.innerHTML = `<div class="ring-dock-inner">${header}${blocks}</div>`;
    $$("[data-progress]", dock).forEach((el) => {
      el.style.width = `${Number(el.dataset.progress) || 0}%`;
    });
  }

  async function ringAction(button) {
    const action = button.dataset.action;
    if (action === "copy") {
      copyText(button.dataset.url);
      return;
    }
    if (action === "copyall") {
      const event = S.data?.active_events.find((e) => String(e.id) === button.dataset.id);
      if (!event) return;
      const lines = event.challenges
        .filter((c) => !c.answered)
        .map((c) => `${c.user_name}: ${c.url}`);
      copyText(lines.join("\n"));
      return;
    }
    if (action === "qr") {
      const event = S.data?.active_events.find((e) => String(e.id) === button.dataset.id);
      if (!event || !event.alarm_slug) return;
      openLinkDialog({
        label: event.alarm_label,
        slug: event.alarm_slug,
        link: event.alarm_link,
        qr_url: event.alarm_qr,
      });
      return;
    }
    const id = button.dataset.id;
    if (!id) return;
    if (action === "force") {
      const ok = await confirmAction({
        title: "Emergency stop?",
        text: "This overrides the challenge before everyone has answered. It is logged in the history.",
        confirmLabel: "Stop anyway",
      });
      if (!ok) return;
      await eventStop(id, true);
    } else if (action === "stop") {
      await eventStop(id, false);
    } else if (action === "snooze") {
      try {
        await api(`/api/events/${id}/snooze`, { method: "POST", body: {} });
        await refresh();
        toast("Snoozed");
      } catch (err) { toast(err.message, "error"); }
    }
  }

  async function eventStop(id, force) {
    try {
      await api(`/api/events/${id}/stop`, { method: "POST", body: { force } });
      await refresh();
      toast("Alarm stopped");
    } catch (err) { toast(err.message, "error"); }
  }

  // ----------------------------------------------------------------- clock
  function tickClock() {
    if (!S.data) return;
    const now = serverNow();
    $("#live-clock").textContent = fmtClock(now);
    $("#live-date").textContent = fmtDate(now);

    const next = S.data.next_alarm;
    if (next && next.next_fire) {
      $("#next-time").textContent = next.time;
      $("#next-label").textContent = next.label;
      $("#next-days").textContent = I18N()?.days(next) || next.days_text;
      $("#next-count").textContent = `${countdownText(next.next_fire)} · ${fmtDate(next.next_fire)}${next.skip_next ? " · " + (I18N()?.translate("next ring skipped") || "next ring skipped") : ""}`;
    } else {
      $("#next-time").textContent = "--:--";
      $("#next-label").textContent = "Nothing scheduled";
      $("#next-days").textContent = "";
      $("#next-count").textContent = "";
    }

    const live = S.data.active_events[0];
    const challenge = live && live.mode === "challenge";
    if (live) {
      const target = live.completion_mode === "count"
        ? Math.min(live.target_count || 1, live.total || 1)
        : (live.total || 0);
      const label = live.completion_mode === "count"
        ? `${live.answered} of ${target} needed`
        : `${live.answered} of ${live.total} answered`;
      $("#answered-ratio").textContent = challenge
        ? label
        : (live.state === "snoozed" ? "Snoozed" : "Standard alarm ringing");
      $("#next-mode").textContent = challenge ? "Challenge" : "Standard";
      const pct = challenge && target ? Math.min(100, Math.round((live.answered / target) * 100)) : (live.state === "snoozed" ? 100 : 0);
      $("#next-progress-fill").style.width = `${pct}%`;
      $("#next-note").textContent = challenge
        ? (live.completion_mode === "count"
          ? `The sound stops after ${target} correct ${target === 1 ? "answer" : "answers"} (${live.total} users selected).`
          : (live.total === 1
            ? "One user must answer; snooze is allowed for this single-user challenge."
            : "All selected users must answer before the sound stops."))
        : "Open the alarm link and hold the stop button to stop it.";
    } else {
      const nextCount = next?.participants?.length || 0;
      $("#answered-ratio").textContent = next?.mode === "challenge"
        ? (next.completion_mode === "count"
          ? `${nextCount} selected · stops after ${next.target_count}`
          : `${nextCount} ${nextCount === 1 ? "user" : "users"} must answer`)
        : "Every alarm stops on your command";
      $("#next-mode").textContent = next ? (next.mode === "challenge" ? "Challenge" : "Standard") : "—";
      $("#next-progress-fill").style.width = "0%";
      $("#next-note").textContent = next?.skip_next
        ? "The next scheduled ring will be skipped; following occurrences still run."
        : next?.mode === "challenge"
          ? (nextCount === 1
            ? "A single-user challenge can be snoozed as well as answered."
            : "When it rings, each selected user gets a private shortlink.")
          : "Standard alarms stop from their link with a long press; snooze stays available here.";
    }

    $$(".ring-elapsed[data-ts]").forEach((el) => {
      el.textContent = durationText(now - Number(el.dataset.ts));
    });
  }

  // ------------------------------------------------------------------ bind
  function bindUI() {
    $$(".tab").forEach((tab) => tab.addEventListener("click", () => setView(tab.dataset.view)));

    $("#new-alarm").addEventListener("click", () => openAlarmDialog(null));
    $("#alarms-empty").addEventListener("click", (event) => {
      if (event.target.closest('[data-action="new-alarm"]')) openAlarmDialog(null);
    });
    $("#alarms").addEventListener("click", (event) => {
      const btn = event.target.closest("[data-action]");
      if (!btn) return;
      const id = btn.dataset.id;
      if (btn.dataset.action === "toggle") {
        const card = btn.closest(".alarm-card");
        toggleAlarm(id, card.classList.contains("off"));
      } else if (btn.dataset.action === "ring") {
        ringNow(id);
      } else if (btn.dataset.action === "edit") {
        const alarm = findAlarm(id);
        if (alarm) openAlarmDialog(alarm);
      } else if (btn.dataset.action === "duplicate") {
        duplicateAlarm(id);
      } else if (btn.dataset.action === "link") {
        const alarm = findAlarm(id);
        if (alarm) openLinkDialog(alarm);
      } else if (btn.dataset.action === "skip") {
        skipAlarm(id, btn.dataset.skip === "1");
      }
    });

    $("#ring-dock").addEventListener("click", (event) => {
      const btn = event.target.closest("button[data-action]");
      if (btn) ringAction(btn);
    });

    $("#add-user-form").addEventListener("submit", addUser);
    $("#users").addEventListener("click", (event) => {
      const btn = event.target.closest("button[data-action]");
      if (btn) userAction(btn);
    });
    $("#users").addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        const row = event.target.closest(".user-row");
        const btn = row?.querySelector('[data-action="save"]');
        if (btn) { event.preventDefault(); userAction(btn); }
      }
    });

    $("#alarm-challenge-count").addEventListener("input", updateChallengeOptions);
    $("#alarm-challenge-order").addEventListener("change", updateChallengeOptions);
    $("#alarm-random-min").addEventListener("change", updateChallengeOptions);
    $("#alarm-random-max").addEventListener("change", updateChallengeOptions);
    $("#alarm-challenge-type").addEventListener("change", () => {
      const type = $("#alarm-challenge-type").value;
      S.challengePlan = [normalizePlanItem({ type })];
      updateChallengeOptions();
    });
    $("#single-param-host").addEventListener("input", (event) => {
      if (!event.target.matches("[data-param-control]")) return;
      const item = normalizePlanItem(S.challengePlan?.[0] || { type: $("#alarm-challenge-type").value });
      item.param = Number(event.target.value);
      S.challengePlan = [item];
    });
    $("#alarm-music-random").addEventListener("change", updateAlarmMusicMode);
    $("#alarm-music-pool").addEventListener("change", (event) => {
      const label = event.target.closest(".pick-user");
      if (label) label.classList.toggle("checked", event.target.checked);
    });
    $("#challenge-plan-add").addEventListener("click", () => {
      if (S.challengePlan.length >= 30) {
        toast("The challenge pool already has 30 entries", "error");
        return;
      }
      syncPlanFromDom();
      S.challengePlan.push(normalizePlanItem({ type: "math" }));
      updateChallengeOptions();
    });
    $("#challenge-plan-add-all").addEventListener("click", () => {
      syncPlanFromDom();
      const existing = new Set(
        S.challengePlan.map((item) => normalizePlanItem(item).type)
      );
      const missing = PLAN_OPTIONS
        .map(([value]) => value)
        .filter((type) => !existing.has(type));
      if (!missing.length) {
        toast("All available challenges are already in the pool");
        return;
      }
      const room = Math.max(0, 30 - S.challengePlan.length);
      const additions = missing.slice(0, room).map((type) =>
        normalizePlanItem({ type })
      );
      if (!additions.length) {
        toast("The challenge pool already has 30 entries", "error");
        return;
      }
      S.challengePlan.push(...additions);
      updateChallengeOptions();
      toast(`Added ${additions.length} challenge${additions.length === 1 ? "" : "s"}`);
    });
    $("#challenge-plan-list").addEventListener("change", (event) => {
      const row = event.target.closest("[data-plan-index]");
      if (!row) return;
      const index = Number(row.dataset.planIndex);
      if (event.target.matches("[data-plan-type]")) {
        const type = event.target.value;
        S.challengePlan[index] = normalizePlanItem({ type });
        updateChallengeOptions();
        return;
      }
      if (event.target.matches("[data-param-control]")) {
        const item = normalizePlanItem(S.challengePlan[index]);
        item.param = Number(event.target.value);
        S.challengePlan[index] = item;
      }
    });
    $("#challenge-plan-list").addEventListener("input", (event) => {
      if (!event.target.matches("[data-param-control]")) return;
      const row = event.target.closest("[data-plan-index]");
      if (!row) return;
      const index = Number(row.dataset.planIndex);
      const item = normalizePlanItem(S.challengePlan[index]);
      item.param = Number(event.target.value);
      S.challengePlan[index] = item;
    });
    $("#challenge-plan-list").addEventListener("click", (event) => {
      const btn = event.target.closest("[data-plan-move]");
      if (!btn) return;
      const index = Number(btn.dataset.planIndex);
      const action = btn.dataset.planMove;
      if (action === "remove") {
        if (S.challengePlan.length <= 1) return;
        syncPlanFromDom();
        S.challengePlan.splice(index, 1);
        updateChallengeOptions();
        return;
      }
      const target = action === "up" ? index - 1 : index + 1;
      if (target < 0 || target >= S.challengePlan.length) return;
      syncPlanFromDom();
      [S.challengePlan[index], S.challengePlan[target]] = [S.challengePlan[target], S.challengePlan[index]];
      updateChallengeOptions();
    });
    $("#links-list").addEventListener("click", (event) => {
      const btn = event.target.closest("button[data-link-action]");
      if (btn) linkAction(btn);
    });
    $("#create-all-link").addEventListener("click", () => openLinkEditor("all", null));
    $("#link-edit-form").addEventListener("submit", saveLinkEditor);
    $("#link-edit-delete").addEventListener("click", deleteAllLink);
    $$("[data-close-link-edit]").forEach((btn) => btn.addEventListener("click", closeLinkEditor));
    $("#question-form").addEventListener("submit", saveQuestion);
    $("#question-option-add").addEventListener("click", addQuestionOption);
    $("#challenge-preview-list").addEventListener("click", (event) => {
      const btn = event.target.closest("[data-preview-type]");
      if (!btn) return;
      const row = btn.closest(".preview-row");
      const control = row?.querySelector("[data-param-control]");
      playChallengePreview(btn.dataset.previewType, control ? control.value : undefined);
    });
    $("#question-option-list").addEventListener("click", (event) => {
      const button = event.target.closest("[data-remove-option]");
      if (button) removeQuestionOption(button);
    });
    $("#question-import-form").addEventListener("submit", importQuestions);
    $("#question-cancel").addEventListener("click", resetQuestionForm);
    $("#question-kind").addEventListener("change", updateQuestionKind);
    updateQuestionKind();
    $("#questions-body").addEventListener("click", (event) => {
      const btn = event.target.closest("button[data-question-action]");
      if (btn) questionAction(btn);
    });
    $("#question-sets-list").addEventListener("click", (event) => {
      const btn = event.target.closest("button[data-set-action]");
      if (btn) questionSetAction(btn);
    });

    $("#music-form").addEventListener("submit", uploadMusic);
    $("#music-list").addEventListener("click", (event) => {
      const btn = event.target.closest("button[data-music-action]");
      if (!btn) return;
      const id = Number(btn.closest(".music-item").dataset.id);
      if (btn.dataset.musicAction === "test") testServerMusic(id);
      else if (btn.dataset.musicAction === "stop") stopServerMusic(id);
      else if (btn.dataset.musicAction === "delete") deleteMusic(id);
    });
    $("#finish-sound-form").addEventListener("submit", uploadFinishSound);
    $("#finish-sounds-list").addEventListener("click", (event) => {
      const btn = event.target.closest("button[data-finish-sound-action]");
      if (!btn) return;
      const id = Number(btn.closest(".music-item").dataset.id);
      if (btn.dataset.finishSoundAction === "delete") deleteFinishSound(id);
    });

    $("#refresh-history").addEventListener("click", refresh);
    $("#settings-form").addEventListener("submit", saveSettings);
    $("#password-form").addEventListener("submit", changePassword);
    $("#audio-test").addEventListener("click", testAudio);
    $("#audio-warning").addEventListener("click", () => setView("settings"));
    $("#refresh-devices").addEventListener("click", refreshDevices);
    $("#finish-beep-save").addEventListener("click", saveFinishBeep);
    $("#finish-beep-test").addEventListener("click", testFinishBeep);
    $("#theme-form").addEventListener("submit", saveTheme);
    $("#setting-theme").addEventListener("change", () => {
      const form = $("#theme-form");
      if (form) form.requestSubmit();
    });
    $("#backup-download").addEventListener("click", downloadBackup);
    $("#backup-restore").addEventListener("click", restoreBackup);
    $("#setting-audio-backend").addEventListener("change", async () => {
      S.audioBackendDirty = true;
      S.deviceDirty = true;
      const select = $("#setting-audio-device");
      if (select) select.value = "";
      S.devicesLoaded = false;
      await loadAudioDevices(true);
      await saveAudioDevice();
    });
    $("#setting-audio-device").addEventListener("change", () => {
      S.deviceDirty = true;
      saveAudioDevice();
    });
    $("#volume-form").addEventListener("submit", saveVolumeTarget);

    $$("[data-close-link]").forEach((btn) => btn.addEventListener("click", closeLinkDialog));
    $("#copy-link").addEventListener("click", () => { if (S.currentLink) copyText(S.currentLink); });

    $("#logout").addEventListener("click", async () => {
      try { await api("/api/logout", { method: "POST", body: {} }); } catch (_err) { /* ignore */ }
      showAuth("login");
    });

    // alarm dialog
    $("#alarm-form").addEventListener("submit", saveAlarm);
    $("#alarm-delete").addEventListener("click", deleteAlarm);
    $$("[data-close-dialog]").forEach((btn) => btn.addEventListener("click", closeAlarmDialog));
    $("#day-picker").addEventListener("click", (event) => {
      const btn = event.target.closest(".day");
      if (!btn) return;
      btn.classList.toggle("on");
      if (btn.classList.contains("on")) $("#alarm-once").value = "";
      updateChallengeOptions();
    });
    $("#alarm-once").addEventListener("change", () => {
      if ($("#alarm-once").value) {
        $$("#day-picker .day").forEach((btn) => btn.classList.remove("on"));
      }
      updateChallengeOptions();
    });
    $("#clear-once").addEventListener("click", () => {
      $("#alarm-once").value = "";
      updateChallengeOptions();
    });
    $$('input[name="mode"]').forEach((input) => input.addEventListener("change", updateChallengeOptions));
    $("#alarm-completion").addEventListener("change", updateChallengeOptions);
    $("#alarm-users").addEventListener("change", (event) => {
      const checked = selectedParticipantIds();
      const max = S.data?.limits?.max_alarm_users || 6;
      if (checked.length > max) {
        event.target.checked = false;
        toast(`An alarm can select at most ${max} users.`, "error");
      }
      updateChallengeOptions();
    });
    $("#random-slug").addEventListener("click", () => {
      $("#alarm-slug").value = randomSlug();
      updateSlugPreview();
    });
    $("#alarm-slug").addEventListener("input", updateSlugPreview);

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && S.data) refresh();
    });
  }

  function bindAuthUI() {
    $("#login-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const error = $("#login-error");
      error.textContent = "";
      const button = $("#login-form button[type=submit]");
      button.disabled = true;
      try {
        await api("/api/login", { method: "POST", body: { password: $("#login-password").value } });
        $("#login-password").value = "";
        await boot();
      } catch (err) {
        error.textContent = err.message;
      } finally { button.disabled = false; }
    });
    $("#setup-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const error = $("#setup-error");
      error.textContent = "";
      const first = $("#setup-password").value;
      const second = $("#setup-password2").value;
      if (first.length < 8) { error.textContent = "Use at least 8 characters."; return; }
      if (first !== second) { error.textContent = "Passwords do not match."; return; }
      const button = $("#setup-form button[type=submit]");
      button.disabled = true;
      try {
        await api("/api/setup", { method: "POST", body: { password: first } });
        $("#setup-password").value = $("#setup-password2").value = "";
        await boot();
      } catch (err) {
        error.textContent = err.message;
      } finally { button.disabled = false; }
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    bindAuthUI();
    boot();
  });
})();
