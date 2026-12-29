"use strict";
const $ = (id) => document.getElementById(id);
const COLORS = ["#1d6fe0", "#c2410c", "#15803d", "#7c3aed", "#be185d", "#0e7490"];
const DAY = 86400000;
const TOUCH = matchMedia("(pointer: coarse)").matches;

const store = {
  get(k) { try { return localStorage.getItem("trip." + k); } catch { return null; } },
  set(k, v) { try { v === null ? localStorage.removeItem("trip." + k) : localStorage.setItem("trip." + k, v); } catch {} },
};

let code = store.get("code");
let me = store.get("name");
let data = null;          // letzter Stand vom Server
let clockOffset = 0;      // Serverzeit minus Gerätezeit
let days = new Set();     // eigene Auswahl als Tagesnummern ab Startdatum
let cannot = false;
let parked = new Set();   // Auswahl, solange "gar nicht" angekreuzt ist
let dirty = false;
let saving = false;
let focusName = null;     // in der Legende hervorgehobene Person
let pick = null;          // in der Auswertung angetippter Zeitraum
let drag = null;

/* ---------- Server ---------- */
async function rpc(fn, args) {
  const { url, key } = window.TRIP_CONFIG;
  if (!url) throw new Error("no_config");
  const res = await fetch(`${url}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: key, "Content-Type": "application/json" },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error("http_" + res.status);
  return res.json();
}

const ERRORS = {
  bad_code: "Der Code stimmt nicht.",
  too_many: "Zu viele Fehlversuche. Warte 10 Minuten und versuch es nochmals.",
  closed: "Die Umfrage ist geschlossen.",
  min_run: "Es müssen mindestens 2 Tage am Stück sein.",
  empty: "Markiere zuerst Tage im Kalender.",
};
const OFFLINE = "Keine Verbindung zum Server. Prüf dein Internet und versuch es nochmals.";

/* ---------- Datum ---------- */
const startMs = () => Date.parse(data.start + "T00:00:00Z");
const total = () => (Date.parse(data.end + "T00:00:00Z") - startMs()) / DAY + 1;
const dateOf = (i) => new Date(startMs() + i * DAY);
const isoOf = (i) => dateOf(i).toISOString().slice(0, 10);
const indexOf = (iso) => (Date.parse(iso + "T00:00:00Z") - startMs()) / DAY;
const fmt = (i, o) => new Intl.DateTimeFormat("de-CH", { timeZone: "UTC", ...o }).format(dateOf(i));
const short = (i) => fmt(i, { weekday: "short", day: "numeric", month: "short" });
const plural = (n) => (n === 1 ? "1 Tag" : `${n} Tage`);
const msLeft = () => Date.parse(data.deadline) - (Date.now() + clockOffset);

/* ---------- Ablauf ---------- */
function show(view) {
  for (const v of ["view-code", "view-name", "view-cal", "load"]) $(v).hidden = v !== view;
}

function accept(state) {
  data = state;
  clockOffset = Date.parse(state.now) - Date.now();
  state.people.forEach((p, i) => { p.color = COLORS[i % COLORS.length]; p.set = new Set(p.days.map(indexOf)); });
  if (me && !state.people.some((p) => p.name === me)) me = null;
  if (me && !dirty) loadMine();
}

function loadMine() {
  const p = data.people.find((x) => x.name === me);
  days = new Set(p.set);
  cannot = p.cannot;
  parked = new Set();
  dirty = false;
}

function route() {
  if (!data) return show("view-code");
  if (!data.closed && !me) { renderNames(); return show("view-name"); }
  renderCal();
  show("view-cal");
}

async function enter(tryCode) {
  try {
    const res = await rpc("trip_state", { p_code: tryCode });
    if (!res.ok) {
      if (res.error === "bad_code") { store.set("code", null); code = null; }
      $("code-msg").textContent = ERRORS[res.error] || OFFLINE;
      show("view-code");
      $("code").value = "";
      $("code").focus();
      return;
    }
    code = tryCode;
    store.set("code", code);
    accept(res);
    route();
  } catch (e) {
    $("code-msg").textContent = e.message === "no_config" ? "Die Seite ist noch nicht fertig eingerichtet." : OFFLINE;
    $("code").value = tryCode;
    show("view-code");
  }
}

$("code-form").addEventListener("submit", (e) => {
  e.preventDefault();
  $("code-msg").textContent = "";
  const v = $("code").value.trim();
  if (v) enter(v);
});
$("code").addEventListener("input", () => {
  $("code-msg").textContent = "";
  if ($("code").value.trim().length === 4) $("code-form").requestSubmit();
});

/* ---------- Namen ---------- */
function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
}
function dot(color) { const d = el("span", { className: "dot" }); d.style.setProperty("--c", color); return d; }

function deadlineText() {
  const when = new Intl.DateTimeFormat("de-CH", { timeZone: "Europe/Zurich", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }).format(new Date(data.deadline));
  const min = Math.max(0, Math.floor(msLeft() / 60000));
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60);
  const left = d ? `noch ${plural(d)} ${h} Std.` : h ? `noch ${h} Std. ${min % 60} Min.` : `noch ${min} Min.`;
  return `Offen bis ${when} (${left})`;
}

function renderNames() {
  const withPhoto = data.hasPhoto && !photoFailed;
  $("name-hint").textContent = `${TOUCH ? "Tippe" : "Klicke"} auf ${withPhoto ? "dich im Foto oder auf " : ""}deinen Namen.`;
  $("name-deadline").textContent = deadlineText();
  const parts = data.people.map(() => []);   // alles, was zu einer Person gehört, leuchtet gemeinsam auf
  const wire = (n, i) => {
    parts[i].push(n);
    const hot = (on) => parts[i].forEach((x) => x.classList.toggle("hot", on));
    n.addEventListener("pointerenter", () => hot(true));
    n.addEventListener("pointerleave", () => hot(false));
    n.addEventListener("pointercancel", () => hot(false));
    n.addEventListener("click", () => { hot(true); setTimeout(() => choose(data.people[i].name), 160); });
    n.style.setProperty("--c", data.people[i].color);
    return n;
  };
  $("names").replaceChildren(...data.people.map((p, i) => {
    const b = el("button", { type: "button" }, dot(p.color), p.name, el("small", { textContent: p.done ? "\u2713" : "" }));
    if (p.done) b.setAttribute("aria-label", `${p.name}, hat schon eingetragen`);
    return el("li", {}, wire(b, i));
  }));
  $("photo").hidden = !withPhoto;
  if (withPhoto) renderPhoto(wire);
}

function choose(name) {
  if (me) return;
  me = name;
  store.set("name", me);
  loadMine();
  route();
  scrollTo(0, 0);
}

/* Gruppenfoto: pro Person eine unsichtbare Fläche über dem ganzen Körper, ein Ring ums Gesicht
   und ein Namensschild. Foto und Positionen kommen erst nach dem Code aus der Datenbank. */
const PHOTO_W = 1287, PHOTO_H = 1222;
let photoSrc = null, photoFailed = false;
function svg(tag, attrs) {
  const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  return n;
}
function renderPhoto(wire) {
  const img = el("img", { alt: "", draggable: false });
  if (photoSrc) img.src = photoSrc;
  else rpc("trip_photo", { p_code: code }).then((r) => {
    if (!r.ok || !r.photo) throw new Error("photo");
    photoSrc = r.photo;
    img.src = photoSrc;
  }).catch(() => { photoFailed = true; if (!$("view-name").hidden) renderNames(); });
  const map = svg("svg", { viewBox: `0 0 ${PHOTO_W} ${PHOTO_H}` });
  const tags = [];
  data.people.map((p, i) => ({ p, i })).filter((x) => x.p.spot).sort((a, b) => a.p.spot.z - b.p.spot.z).forEach(({ p, i }) => {
    const { poly, face, label } = p.spot;
    const g = wire(svg("g", {}), i);
    g.append(svg("polygon", { points: poly.join(" ") }), svg("circle", { cx: face[0], cy: face[1], r: face[2] }));
    map.append(g);
    const t = wire(el("button", { type: "button", className: "tag", tabIndex: -1, textContent: p.name + (p.done ? " \u2713" : "") }), i);
    t.style.left = (label[0] / PHOTO_W) * 100 + "%";
    t.style.top = (label[1] / PHOTO_H) * 100 + "%";
    tags.push(t);
  });
  $("photo").replaceChildren(img, map, ...tags);
}

$("switch").addEventListener("click", () => {
  if (dirty && !confirm("Deine Änderungen sind nicht gespeichert. Trotzdem wechseln?")) return;
  me = null; dirty = false; focusName = null; store.set("name", null);
  route();
});

/* ---------- Kalender ---------- */
let cells = [];
function buildGrid() {
  const lead = (dateOf(0).getUTCDay() + 6) % 7;
  const n = total();
  const weeks = Math.ceil((lead + n) / 7);
  cells = [];
  const rows = [];
  for (let w = 0; w < weeks; w++) {
    const row = el("div", { className: "week" });
    for (let d = 0; d < 7; d++) {
      const i = w * 7 + d - lead;
      const inside = i >= 0 && i < n;
      const c = el(inside ? "button" : "div", { className: inside ? "day" : "day out" });
      const num = el("span", { className: "num" });
      const dayNo = dateOf(i).getUTCDate();
      if (i === 0 || dayNo === 1) num.append(el("b", { textContent: `${dayNo}. ${fmt(i, { month: "short" }).replace(".", "")}` }));
      else num.textContent = dayNo;
      c.append(num);
      if (inside) {
        c.type = "button";
        c.dataset.i = i;
        c.append(el("span", { className: "dots" }));
        cells[i] = c;
      } else c.setAttribute("aria-hidden", "true");
      row.append(c);
    }
    rows.push(row);
  }
  $("grid").replaceChildren(...rows);
  $("grid").dataset.key = data.start + data.end;
}

function renderCal() {
  if ($("grid").dataset.key !== data.start + data.end) buildGrid();
  const closed = data.closed;
  const mine = data.people.find((p) => p.name === me);
  const done = data.people.filter((p) => p.done).length;

  $("cal-title").textContent = closed ? "Wann es passt" : "Wann kannst du?";
  $("cal-sub").textContent = closed ? `Geschlossen. ${done} von ${data.people.length} haben eingetragen.` : deadlineText();
  $("switch").hidden = closed;
  $("switch").textContent = closed ? "" : `${me}, wechseln`;
  $("grid").classList.toggle("readonly", closed);
  $("grid").classList.toggle("focus", !!focusName);
  $("grid").style.setProperty("--me", mine ? mine.color : "");
  $("cannot-row").hidden = $("bar").hidden = closed;
  $("cannot").checked = cannot;

  const others = closed ? data.people : data.people.filter((p) => p !== mine);
  cells.forEach((c, i) => {
    const on = !closed && days.has(i);
    const mon = dateOf(i).getUTCDay() === 1, sun = dateOf(i).getUTCDay() === 0;
    c.classList.toggle("on", on);
    c.classList.toggle("first", on && (!days.has(i - 1) || mon));
    c.classList.toggle("last", on && (!days.has(i + 1) || sun));
    c.classList.toggle("pick", !!pick && i >= pick.from && i <= pick.to);
    c.lastChild.replaceChildren(...others.map((p) => {
      const s = el("i", { className: p.set.has(i) ? "yes" + (p.name === focusName ? " hit" : "") : "" });
      s.style.setProperty("--c", p.color);
      return s;
    }));
    const who = others.filter((p) => p.set.has(i)).map((p) => p.name);
    c.title = who.length ? "Können: " + who.join(", ") : "";
    c.setAttribute("aria-label", fmt(i, { weekday: "long", day: "numeric", month: "long" }) + (who.length ? `. Können: ${who.join(", ")}` : ""));
    if (closed) c.removeAttribute("aria-pressed"); else c.setAttribute("aria-pressed", on);
  });

  $("legend").replaceChildren(...others.map((p) => {
    const b = el("button", { type: "button", className: p.done ? "" : "open" }, dot(p.color),
      p.name + (!p.done ? ": offen" : p.cannot ? ": kann nicht" : ""));
    b.setAttribute("aria-pressed", p.name === focusName);
    b.addEventListener("click", () => { focusName = focusName === p.name ? null : p.name; renderCal(); });
    return b;
  }));

  renderBar(mine);
  $("results").hidden = !closed;
  if (closed) renderResults();
}

function renderBar(mine) {
  const n = days.size;
  $("save").disabled = saving || !dirty || (!n && !cannot);
  $("save").textContent = saving ? "Speichert…" : "Speichern";
  $("bar-text").textContent =
    cannot ? (dirty ? "Kann gar nicht, noch nicht gespeichert" : "Gespeichert: kann gar nicht")
    : !n ? (TOUCH ? "Tippe Tage an, oder halte und ziehe darüber." : "Klicke oder ziehe über die Tage, an denen du kannst.")
    : dirty ? `${plural(n)}, noch nicht gespeichert`
    : mine && mine.done ? `${plural(n)} gespeichert` : plural(n);
}

/* Läufe, die kürzer als das Minimum sind, entfernen. Gibt true zurück, wenn etwas wegfiel. */
function pruneShort() {
  let cut = false;
  for (let i = 0, n = total(); i < n; i++) {
    if (!days.has(i)) continue;
    let j = i;
    while (days.has(j + 1)) j++;
    if (j - i + 1 < data.minRun) { for (let k = i; k <= j; k++) days.delete(k); cut = true; }
    i = j;
  }
  return cut;
}

function paint(anchor, current, adding, base) {
  days = new Set(base);
  for (let i = Math.min(anchor, current); i <= Math.max(anchor, current); i++) adding ? days.add(i) : days.delete(i);
}

function finish(anchor, current, adding) {
  if (adding) {
    let lo = anchor, hi = anchor;
    const grow = () => { while (days.has(lo - 1)) lo--; while (days.has(hi + 1)) hi++; };
    grow();
    while (hi - lo + 1 < data.minRun) {
      days.add(hi + 1 < total() ? hi + 1 : lo - 1);
      grow();
    }
  } else if (pruneShort()) {
    toast("Einzelne Tage gehen nicht, mindestens 2 am Stück.");
  }
  dirty = true;
  if (days.size) cannot = false;
}

function toggle(i) {
  const adding = !days.has(i);
  paint(i, i, adding, days);
  finish(i, i, adding);
  renderCal();
}

const cellAt = (x, y) => {
  const c = document.elementFromPoint(x, y)?.closest("[data-i]");
  return c ? Number(c.dataset.i) : null;
};
const grid = $("grid");
/* Maus: sofort malen. Finger: senkrecht wischen scrollt die Seite, seitwärts wischen
   oder kurz halten und dann ziehen markiert Tage, antippen schaltet einen Tag um. */
const HOLD_MS = 220, SLOP = 8;

function startPaint() {
  clearTimeout(drag.timer);
  drag.active = true;
  cells[drag.anchor].classList.remove("press");
  try { grid.setPointerCapture(drag.id); } catch {}
  cannot = false;
  paint(drag.anchor, drag.current, drag.adding, drag.base);
  renderCal();
}
function dropDrag() {
  clearTimeout(drag.timer);
  cells[drag.anchor].classList.remove("press");
  drag = null;
}

grid.addEventListener("pointerdown", (e) => {
  if (data.closed || saving || drag || e.button !== 0 || !e.isPrimary) return;
  const i = cellAt(e.clientX, e.clientY);
  if (i === null) return;
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY, anchor: i, current: i, adding: !days.has(i), base: new Set(days), wasCannot: cannot, active: false };
  if (e.pointerType === "mouse") return startPaint();
  cells[i].classList.add("press");
  drag.timer = setTimeout(() => { startPaint(); navigator.vibrate?.(10); }, HOLD_MS);
});
grid.addEventListener("pointermove", (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  if (!drag.active) {
    const dx = Math.abs(e.clientX - drag.x), dy = Math.abs(e.clientY - drag.y);
    if (dy > SLOP && dy >= dx) return dropDrag();
    if (dx <= SLOP) return;
    startPaint();
  }
  // Am Rand mitscrollen, damit man auch über den sichtbaren Teil hinaus ziehen kann.
  if (e.clientY > $("bar").getBoundingClientRect().top - 20) scrollBy(0, 10);
  else if (e.clientY < 30) scrollBy(0, -10);
  const i = cellAt(e.clientX, e.clientY);
  if (i === null || i === drag.current) return;
  drag.current = i;
  paint(drag.anchor, i, drag.adding, drag.base);
  renderCal();
});
// Während des Malens darf die Seite nicht mitscrollen.
grid.addEventListener("touchmove", (e) => { if (drag?.active && e.cancelable) e.preventDefault(); }, { passive: false });
grid.addEventListener("contextmenu", (e) => { if (!data.closed) e.preventDefault(); });
grid.addEventListener("pointerup", (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const { anchor, current, adding, active } = drag;
  dropDrag();
  if (!active) return toggle(anchor);
  finish(anchor, current, adding);
  renderCal();
});
grid.addEventListener("pointercancel", (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const { base, wasCannot, active } = drag;
  dropDrag();
  if (active) { days = base; cannot = wasCannot; renderCal(); }
});
// Tastatur: Enter und Leertaste lösen click mit detail 0 aus, die Maus läuft über pointer-Events.
grid.addEventListener("click", (e) => {
  const c = e.target.closest("[data-i]");
  if (c && e.detail === 0 && !data.closed && !saving) toggle(Number(c.dataset.i));
});
grid.addEventListener("keydown", (e) => {
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
  const c = e.target.closest("[data-i]");
  if (!step || !c) return;
  e.preventDefault();
  cells[Number(c.dataset.i) + step]?.focus();
});

$("cannot").addEventListener("change", (e) => {
  cannot = e.target.checked;
  // Markierte Tage merken, damit ein versehentliches Häkchen nichts löscht.
  if (cannot) { parked = days; days = new Set(); } else { days = parked; parked = new Set(); }
  dirty = true;
  renderCal();
});

$("save").addEventListener("click", async () => {
  saving = true;
  renderCal();
  try {
    const res = await rpc("trip_save", { p_code: code, p_name: me, p_days: [...days].sort((a, b) => a - b).map(isoOf), p_cannot: cannot });
    if (res.ok) { dirty = false; accept(res); toast("Gespeichert. Du kannst es bis zum Schluss ändern."); }
    else {
      toast(ERRORS[res.error] || "Speichern hat nicht geklappt. Versuch es nochmals.");
      if (res.error === "closed") { dirty = false; saving = false; return refresh(); }
    }
  } catch { toast(OFFLINE); }
  saving = false;
  route();
});

/* ---------- Auswertung ---------- */
/* Alle Zeiträume ab der Mindestlänge, die sich nicht verlängern lassen, ohne dass jemand wegfällt. */
function bestWindows() {
  const n = total(), out = [];
  const can = (from, to) => data.people.filter((p) => { for (let i = from; i <= to; i++) if (!p.set.has(i)) return false; return true; });
  for (let from = 0; from < n; from++) {
    for (let to = from + data.minRun - 1; to < n; to++) {
      const who = can(from, to);
      if (who.length < 2) break;
      const wider = (from > 0 && can(from - 1, to).length === who.length) || (to < n - 1 && can(from, to + 1).length === who.length);
      if (!wider) out.push({ from, to, who });
    }
  }
  return out.sort((a, b) => b.who.length - a.who.length || (b.to - b.from) - (a.to - a.from) || a.from - b.from);
}

function renderResults() {
  const all = data.people.length;
  const list = bestWindows().slice(0, 6);
  const missing = data.people.filter((p) => !p.done).map((p) => p.name);
  const kids = [];
  if (list.length) {
    kids.push(el("ol", {}, ...list.map((w) => {
      const out = data.people.filter((p) => !w.who.includes(p)).map((p) => p.name);
      const b = el("button", { type: "button" },
        el("strong", { textContent: `${short(w.from)} bis ${short(w.to)}` }),
        el("span", { textContent: plural(w.to - w.from + 1) }),
        el("small", { textContent: out.length ? `${w.who.length} von ${all} können, ohne ${out.join(", ")}` : `Alle ${all} können` }));
      const sel = !!pick && pick.from === w.from && pick.to === w.to;
      b.setAttribute("aria-pressed", sel);
      b.addEventListener("click", () => { pick = sel ? null : w; renderCal(); });
      return el("li", {}, b);
    })));
  } else kids.push(el("p", { textContent: "Es gibt keinen Zeitraum, an dem mindestens zwei Leute zusammen können." }));
  if (missing.length) kids.push(el("p", { textContent: `Nicht ausgefüllt: ${missing.join(", ")}` }));
  $("results").replaceChildren(...kids);
}

/* ---------- Rest ---------- */
let toastTimer;
function toast(text) {
  $("toast").textContent = text;
  $("toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), 3500);
}

async function refresh() {
  if (!data || saving || drag || document.hidden) return;
  try {
    const res = await rpc("trip_state", { p_code: code });
    if (!res.ok || saving || drag) return;
    const same = (s) => JSON.stringify([s.closed, s.deadline, s.start, s.end, s.people.map((p) => [p.name, p.days, p.cannot, p.done])]);
    if (same(res) === same(data)) {   // nichts Neues: nur den Countdown nachführen, damit der Fokus bleibt
      if (!data.closed) $("name-deadline").textContent = $("cal-sub").textContent = deadlineText();
      return;
    }
    accept(res);
    route();
  } catch {}
}
setInterval(refresh, 20000);
document.addEventListener("visibilitychange", refresh);
setInterval(() => { if (data && !data.closed && msLeft() < 0) refresh(); }, 1000);
addEventListener("beforeunload", (e) => { if (dirty && !data?.closed) e.preventDefault(); });

if (code) enter(code); else { show("view-code"); $("code").focus(); }
