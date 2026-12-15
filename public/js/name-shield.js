/* Name Shield (mathmatix.ai/name-shield). Generated from the tool's single-file source; see utils/nameShield/README.md.
   This page must never send anything anywhere: no fetch, XHR, WebSocket, beacon or form post. tests/unit/nameShieldPage.test.js checks it. */
/* global pdfjsLib, PDFLib */
"use strict";
const $ = id => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const LAYOUTS = { alg: { first: [{ x: .60, y: .042, w: .38, h: .036 }], other: [{ x: .56, y: .055, w: .30, h: .04 }] },
                  geo: { first: [{ x: .50, y: .066, w: .40, h: .031 }], other: [{ x: .55, y: .058, w: .33, h: .036 }] },
                  other: { first: [{ x: .55, y: .05, w: .40, h: .04 }], other: [{ x: .55, y: .05, w: .35, h: .04 }] } };
const S = { pdf: null, img: [], files: [], pages: [], layouts: JSON.parse(JSON.stringify(LAYOUTS)), layout: "alg", pps: 3, cur: 0, meta: {}, roster: [], prev: {}, out: null };
try {
  const t = JSON.parse(localStorage.getItem("nameshield.layouts") || "null"); if (t) Object.keys(LAYOUTS).forEach(k => { if (t[k] && t[k].first && t[k].other) S.layouts[k] = t[k]; });
  const l = localStorage.getItem("nameshield.layout"); if (l && S.layouts[l]) S.layout = l; const n = +localStorage.getItem("nameshield.pps"); if (n) S.pps = clamp(Math.round(n), 1, 20);
} catch {}
function saveTpl() { try { localStorage.setItem("nameshield.layouts", JSON.stringify(S.layouts)); localStorage.setItem("nameshield.layout", S.layout); localStorage.setItem("nameshield.pps", S.pps); } catch {} }

/* ---------------- tabs ---------------- */
$("tab1").onclick = () => { $("tab1").classList.add("on"); $("tab2").classList.remove("on"); $("t1").classList.remove("hide"); $("t2").classList.add("hide"); };
$("tab2").onclick = () => { $("tab2").classList.add("on"); $("tab1").classList.remove("on"); $("t2").classList.remove("hide"); $("t1").classList.add("hide"); };
function wireDrop(drop, input, fn) {
  drop.onclick = () => input.click();
  input.onchange = () => { if (input.files.length) fn([...input.files]); input.value = ""; };
  drop.ondragover = e => { e.preventDefault(); drop.classList.add("over"); };
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove("over"); const f = [...e.dataTransfer.files]; if (f.length) fn(f); };
}
function download(bytes, name, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type })); const a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
}
const openPdf = bytes => pdfjsLib.getDocument({ data: bytes, isEvalSupported: false, useSystemFonts: false, disableAutoFetch: true, disableStream: true, disableRange: true }).promise;

/* ---------------- codes ---------------- */
const norm = s => (s || "").trim().replace(/\s+/g, " ").toLowerCase();
function reserved() { const r = new Set(Object.values(S.prev)); S.roster.forEach(p => r.add(p.code)); return r; }
function newCode(used) { for (let k = 0; k < 5000; k++) { const c = String(100 + Math.floor(Math.random() * 900)); if (!used.has(c)) { used.add(c); return c; } } throw new Error("Out of codes"); }
function knownCode(name) { const n = norm(name); if (!n) return null; if (S.prev[n]) return S.prev[n]; const r = S.roster.find(p => norm(p.name) === n); return r ? r.code : null; }
const COLORS = ["#1F3655", "#B26A00", "#2E6B45", "#7A3E9D", "#C0392B", "#0F7C8A", "#8A6D1B", "#555555"];
const colorOf = f => COLORS[f % COLORS.length];
const liveFiles = () => S.files.map((F, f) => f).filter(f => !S.files[f].gone);
const multi = () => liveFiles().length > 1;
const scanNo = f => liveFiles().indexOf(f) + 1;
const fileOf = i => S.files[S.img[i].file];
const tplOf = i => S.layouts[fileOf(i).layout];
const TH = () => [...$("thumbs").querySelectorAll(".th")];
function students() {
  const st = []; let cur = null;
  S.pages.forEach((p, i) => { if (p.start || !cur) { cur = { first: i, pages: [], file: S.img[i].file }; st.push(cur); } cur.pages.push(i); });
  // A paper belongs to the scan most of its pages came from (a tie goes to its first page), so one stray page never moves a student to another scan.
  st.forEach(s => { const n = {}; s.pages.forEach(q => n[S.img[q].file] = (n[S.img[q].file] || 0) + 1); Object.keys(n).forEach(f => { if (n[f] > n[s.file]) s.file = +f; }); });
  const res = reserved(), used = new Set(res), dup = {}, byName = {};
  st.forEach(s => { const m = S.meta[s.first] || (S.meta[s.first] = { code: "", name: "", crop: "" }); s.m = m; const k = knownCode(m.name); if (k) { m.code = k; m.known = true; } else m.known = false; const n = norm(m.name); if (n) { const d = s.file + "|" + n; dup[d] = (dup[d] || 0) + 1; } });
  st.forEach(s => {
    const m = s.m; if (m.known) return; const n = norm(m.name);
    if (n && byName[n]) { m.code = byName[n]; return; }
    if (!m.code || used.has(m.code)) m.code = newCode(used); else used.add(m.code);
    if (n) byName[n] = m.code;
  });
  st.dups = Object.keys(dup).filter(k => dup[k] > 1);
  return st;
}
function boxesOf(i) { const p = S.pages[i]; return p.boxes || (p.start ? tplOf(i).first : tplOf(i).other); }

/* ---------------- load scan ---------------- */
function summary() { const live = liveFiles(); return live.length === 1 ? S.files[live[0]].name + ".pdf · " + S.img.length + " pages" : live.length + " scans · " + S.img.length + " pages in all"; }
async function loadScans(files, add) {
  if (S.pdf && S.pdf !== true) return;                                   // still reading an earlier choice
  files = files.filter(f => /\.pdf$/i.test(f.name) || f.type === "application/pdf").sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (!files.length) { $("info1").innerHTML = '<span class="warn">Choose PDF files.</span>'; return; }
  if (!add || !S.img.length) { add = false; S.files = []; S.img = []; S.pages = []; S.meta = {}; S.cur = 0; $("thumbs").innerHTML = ""; }
  HIST.length = 0; $("undo").disabled = true; S.out = null; $("out1").classList.add("hide"); $("status1").textContent = ""; $("work").classList.add("hide");
  const c = document.createElement("canvas"); $("bar0").classList.remove("hide"); const bad = []; const firstNew = S.img.length; S.pdf = "busy";
  for (let k = 0; k < files.length; k++) {
    const f = files[k]; const base = S.img.length; let pushed = false, doc = null;
    try {
      doc = await openPdf(new Uint8Array(await f.arrayBuffer())); const n = doc.numPages; const fi = S.files.length;
      let name = f.name.replace(/\.pdf$/i, ""); for (let t = 2; S.files.some(F => !F.gone && F.name === name); t++) name = f.name.replace(/\.pdf$/i, "") + " (" + t + ")";
      S.files.push({ name, n, pps: S.pps, layout: S.layout, gone: false }); pushed = true;
      for (let i = 0; i < n; i++) {
        $("info1").textContent = "Reading " + f.name + (files.length > 1 ? " (scan " + (k + 1) + " of " + files.length + ")" : "") + ": page " + (i + 1) + " of " + n + " … (this is the slow part; it only happens once)"; $("bar0").firstChild.style.width = ((k + i / n) / files.length * 100) + "%";
        const size = await renderTo(doc, c, i, 2000); const blob = await new Promise(r => c.toBlob(r, "image/jpeg", .9));
        S.img.push({ blob, w: c.width, h: c.height, pw: size.w, ph: size.h, src: i, file: fi }); S.pages.push({ start: i % S.pps === 0, boxes: null }); addThumb(S.img.length - 1, c);
      }
    } catch (e) {
      bad.push(f.name + " (" + (e.message || e) + ")"); const th = TH(); for (let i = base; i < th.length; i++) th[i].remove(); S.img.length = base; S.pages.length = base; if (pushed) S.files.pop();
    }
    try { if (doc) doc.destroy(); } catch {}
  }
  $("bar0").classList.add("hide"); const warn = bad.length ? ' <span class="warn">Could not open: ' + bad.map(x => x.replace(/[<>&]/g, "")).join("; ") + ".</span>" : "";
  if (!S.img.length) { S.pdf = null; $("info1").innerHTML = warn || '<span class="warn">No pages found.</span>'; return; }
  S.pdf = true; $("work").classList.remove("hide"); $("info1").innerHTML = ""; $("info1").textContent = summary(); if (warn) $("info1").insertAdjacentHTML("beforeend", warn);
  $("drop1").firstChild.textContent = "Drop PDFs here to start over with different scans"; 
  renderScans(); paintThumbs(); await showPage(add && S.img.length > firstNew ? firstNew : 0); refreshStudents(true);
}
wireDrop($("drop1"), $("file1"), files => loadScans(files, false));
$("addscan").onclick = () => $("fileadd").click();
$("fileadd").onchange = () => { const f = [...$("fileadd").files]; $("fileadd").value = ""; if (f.length) loadScans(f, true); };
function loadImg(i) { return new Promise((res, rej) => { const u = URL.createObjectURL(S.img[i].blob); const im = new Image(); im.onload = () => { URL.revokeObjectURL(u); res(im); }; im.onerror = () => rej(new Error("Could not read page " + (i + 1))); im.src = u; }); }
async function drawPage(canvas, i, longSide) {
  const im = await loadImg(i); const sc = Math.min(1, longSide / Math.max(im.width, im.height)); canvas.width = Math.round(im.width * sc); canvas.height = Math.round(im.height * sc);
  const ctx = canvas.getContext("2d"); ctx.imageSmoothingQuality = "high"; ctx.drawImage(im, 0, 0, canvas.width, canvas.height); return { w: S.img[i].pw, h: S.img[i].ph };
}
// Pages per student is set for each scan. Applying it redraws that scan's student boundaries and forgets names typed for that scan.
function applyPps(f) {
  const n = clamp(S.files[f].pps || 1, 1, 20); let k = 0; S.pages.forEach((p, i) => { if (S.img[i].file !== f) return; p.start = k % n === 0; delete S.meta[i]; k++; });
  if (S.pages.length) S.pages[0].start = true; S.pps = n; saveTpl();
}
function renderScans() {
  const live = liveFiles(), many = live.length > 1; const kinds = [...$("layout").options].map(o => `<option value="${o.value}">${o.textContent}</option>`).join("");
  $("scans").innerHTML = "<tr><th>Scan</th><th>Pages</th><th>Pages per student</th><th>Kind of test (sets the box positions)</th><th></th></tr>" + live.map(f =>
    `<tr data-f="${f}"><td><i class="dot" style="background:${colorOf(f)}"></i><b>${many ? scanNo(f) + " · " : ""}</b><span class="nm"></span></td><td class="np"></td><td><input type="number" class="pps" min="1" max="20"> <button class="btn apply">Apply</button></td><td><select class="kind">${kinds}</select></td><td>${many ? '<button class="btn rm" title="Take this scan out. The other scans stay as they are.">Remove</button>' : ""}</td></tr>`).join("");
  const fx = $("fixscan"), old = fx.value; fx.innerHTML = live.map(f => `<option value="${f}"></option>`).join(""); [...fx.options].forEach(o => o.textContent = "scan " + scanNo(+o.value) + " · " + S.files[+o.value].name); if (live.includes(+old)) fx.value = old; $("fixwrap").classList.toggle("hide", !many);
  [...$("scans").rows].slice(1).forEach(tr => {
    const f = +tr.dataset.f, F = S.files[f]; tr.querySelector(".nm").textContent = F.name; tr.querySelector(".np").textContent = S.img.filter(x => x.file === f).length;
    const inp = tr.querySelector(".pps"); inp.value = F.pps; const sel = tr.querySelector(".kind"); sel.value = F.layout; sel.onchange = () => setKind(f, sel.value);
    const apply = () => { if (S.pdf !== true) return; F.pps = clamp(parseInt(inp.value) || 1, 1, 20); inp.value = F.pps; applyPps(f); S.out = null; $("out1").classList.add("hide"); paintThumbs(); showPage(S.cur); refreshStudents(true); };
    tr.querySelector(".apply").onclick = apply; inp.onkeydown = e => { if (e.key === "Enter") apply(); };
    const rm = tr.querySelector(".rm"); if (rm) rm.onclick = () => removeScan(f);
  });
}
// Take one scan out. Its pages go; every other paper keeps its code and typed name.
function removeScan(f) {
  if (S.pdf !== true || liveFiles().length < 2) return; const st = students(); const nodes = TH(); const img = [], pages = [], meta = {}, keep = [];
  st.forEach(s => { let first = true; s.pages.forEach(i => { if (S.img[i].file === f) { nodes[i].remove(); return; } const p = S.pages[i]; p.start = first; if (first) meta[img.length] = s.m; first = false; img.push(S.img[i]); pages.push(p); keep.push(nodes[i]); }); });
  S.img = img; S.pages = pages; S.meta = meta; S.files[f].gone = true; HIST.length = 0; $("undo").disabled = true; seatThumbs(keep); S.cur = clamp(S.cur, 0, pages.length - 1);
  $("info1").textContent = summary(); afterOrder();
}

async function renderTo(doc, canvas, pageNo, longSide) {
  const page = await doc.getPage(pageNo + 1); const v1 = page.getViewport({ scale: 1 }); const sc = longSide / Math.max(v1.width, v1.height); const vp = page.getViewport({ scale: sc });
  canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height); const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height); await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return { w: v1.width, h: v1.height };
}
function addThumb(i, src) {
  const d = document.createElement("div"); d.className = "th"; d.dataset.i = i; d.draggable = true; const at = () => +d.dataset.i;
  d.innerHTML = '<div class="im"><canvas></canvas><div class="ov"></div><button class="mv l" title="Move this page one place earlier">◀</button><button class="mv r" title="Move this page one place later">▶</button></div><div class="cap"><span><span class="pn">p' + (i + 1) + '</span> <span class="code"></span></span><label title="This page starts a new student"><input type="checkbox"> new</label></div>';
  $("thumbs").appendChild(d); const t = d.querySelector("canvas"); const sc = 300 / Math.max(src.width, src.height); t.width = Math.round(src.width * sc); t.height = Math.round(src.height * sc);
  const ctx = t.getContext("2d"); ctx.imageSmoothingQuality = "high"; ctx.drawImage(src, 0, 0, t.width, t.height);
  d.querySelector(".im").onclick = () => showPage(at());
  d.querySelector(".mv.l").onclick = e => { e.stopPropagation(); stepPage(at(), -1); };
  d.querySelector(".mv.r").onclick = e => { e.stopPropagation(); stepPage(at(), 1); };
  d.querySelector("input").onchange = e => { const i = at(); S.pages[i].start = e.target.checked || i === 0; paintThumbs(); if (S.cur === i) showPage(i); refreshStudents(true); };
  d.ondragstart = e => { if (!S.img.length || S.pdf !== true) { e.preventDefault(); return; } dragFrom = at(); d.classList.add("dragging"); e.dataTransfer.effectAllowed = "move"; try { e.dataTransfer.setData("text/plain", "page"); } catch {} };
  d.ondragend = () => { dragFrom = -1; document.querySelectorAll(".th.dragging,.th.dropt").forEach(x => x.classList.remove("dragging", "dropt")); };
  d.ondragover = e => { if (dragFrom < 0) return; e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (at() !== dragFrom) d.classList.add("dropt"); };
  d.ondragleave = () => d.classList.remove("dropt");
  d.ondrop = e => { if (dragFrom < 0) return; e.preventDefault(); e.stopPropagation(); const f = dragFrom; dragFrom = -1; d.classList.remove("dropt"); movePage(f, at()); };
}

/* ---------------- put pages in order ---------------- */
let dragFrom = -1; const HIST = [];
function snapshot() { HIST.push({ img: S.img.slice(), pages: S.pages.map(p => Object.assign({}, p)), meta: Object.assign({}, S.meta), nodes: TH(), cur: S.cur }); if (HIST.length > 60) HIST.shift(); $("undo").disabled = false; }
function seatThumbs(nodes) { nodes.forEach((d, k) => { d.dataset.i = k; d.querySelector(".pn").textContent = "p" + (k + 1); $("thumbs").appendChild(d); }); }
function afterOrder() { S.out = null; $("out1").classList.add("hide"); $("status1").textContent = ""; paintThumbs(); renderScans(); showPage(S.cur); refreshStudents(true); }
// order[k] = the old position of the page that goes to position k. sizes = pages per student afterward; left out, every student keeps the same positions.
// who[k] = which of the old students is the k-th student afterward; left out, the students stay in the same order. A student's code and typed name always travel with that student.
function reorder(order, sizes, who) {
  if (S.pdf !== true || (!sizes && order.every((o, k) => o === k))) return;
  const st = students(); sizes = sizes || st.map(s => s.pages.length); snapshot();
  const nodes = TH(); S.img = order.map(o => S.img[o]); S.pages = order.map(o => S.pages[o]); seatThumbs(order.map(o => nodes[o]));
  const meta = {}; let pos = 0; S.pages.forEach(p => p.start = false);
  sizes.forEach((sz, k) => { if (!sz) return; S.pages[pos].start = true; meta[pos] = st[who ? who[k] : k].m; pos += sz; });
  S.meta = meta; S.cur = order.indexOf(S.cur); afterOrder();
}
// Move one page to position j. Inside one student the pages just trade places. Across students, the page leaves its student and joins the one that owns position j.
function movePage(i, j) {
  const n = S.pages.length; if (S.pdf !== true || i === j || j < 0 || j >= n || i < 0 || i >= n) return;
  const st = students(); const own = []; st.forEach((s, k) => s.pages.forEach(p => own[p] = k)); const sizes = st.map(s => s.pages.length);
  if (own[i] !== own[j]) { sizes[own[i]]--; sizes[own[j]]++; }
  const order = [...Array(n).keys()]; order.splice(i, 1); order.splice(j, 0, i); reorder(order, sizes);
}
// The arrows move a page one place. Crossing into the next student is one step: the page changes students before it changes position.
function stepPage(i, dir) {
  const n = S.pages.length, j = i + dir; if (S.pdf !== true || j < 0 || j >= n) return;
  const st = students(); const own = []; st.forEach((s, k) => s.pages.forEach(p => own[p] = k));
  if (own[i] === own[j]) return movePage(i, j);
  const sizes = st.map(s => s.pages.length); sizes[own[i]]--; sizes[own[j]]++; reorder([...Array(n).keys()], sizes);
}
// Both order fixes work inside one scan: the one chosen next to the buttons (with a single scan, that scan).
function fixTarget() { const live = liveFiles(); const f = +$("fixscan").value; return live.includes(f) ? f : live[0]; }
$("swap2").onclick = () => {
  if (S.pdf !== true) return; const f = fixTarget(), st = students(); const P = []; st.forEach(s => { if (s.file === f) P.push(...s.pages); });
  const order = [...Array(S.pages.length).keys()]; for (let k = 0; k + 1 < P.length; k += 2) { order[P[k]] = P[k + 1]; order[P[k + 1]] = P[k]; } reorder(order);
};
$("revall").onclick = () => {
  if (S.pdf !== true) return; const f = fixTarget(), st = students(); const idx = []; st.forEach((s, k) => { if (s.file === f) idx.push(k); }); const P = []; idx.forEach(k => P.push(...st[k].pages));
  const order = [...Array(S.pages.length).keys()]; P.forEach((q, k) => order[q] = P[P.length - 1 - k]);
  const sizes = st.map(s => s.pages.length), who = st.map((s, k) => k); idx.forEach((k, m) => { const from = idx[idx.length - 1 - m]; sizes[k] = st[from].pages.length; who[k] = from; });
  reorder(order, sizes, who);
};
$("undo").onclick = () => {
  const h = HIST.pop(); $("undo").disabled = !HIST.length; if (!h || S.pdf !== true) return;
  S.img = h.img; S.pages = h.pages; S.meta = h.meta; S.cur = h.cur; seatThumbs(h.nodes); afterOrder();
};
$("mvl").onclick = () => stepPage(S.cur, -1); $("mvr").onclick = () => stepPage(S.cur, 1);
function paintThumbs() {
  const st = students(); const codeAt = {}; st.forEach(s => codeAt[s.first] = s.m.code); const host = $("thumbs"); const many = multi(); host.classList.toggle("multi", many);
  const th = TH();
  th.forEach((d, i) => {
    const p = S.pages[i]; d.classList.toggle("start", !!p.start); d.classList.toggle("cur", i === S.cur); d.style.setProperty("--fc", colorOf(S.img[i].file));
    d.querySelector("input").checked = !!p.start; d.querySelector(".code").textContent = p.start ? "ID " + codeAt[i] : "";
    d.querySelector(".ov").innerHTML = boxesOf(i).map(b => `<i style="left:${b.x * 100}%;top:${b.y * 100}%;width:${b.w * 100}%;height:${b.h * 100}%"></i>`).join("");
  });
  host.querySelectorAll(".sep").forEach(x => x.remove());
  if (many) st.forEach((s, k) => {
    if (k && st[k - 1].file === s.file) return; let n = 0, pg = 0; for (let j = k; j < st.length && st[j].file === s.file; j++) { n++; pg += st[j].pages.length; }
    const sep = document.createElement("div"); sep.className = "sep"; sep.style.setProperty("--fc", colorOf(s.file)); sep.textContent = "Scan " + scanNo(s.file) + " · " + S.files[s.file].name + " · " + n + " student" + (n === 1 ? "" : "s") + ", " + pg + " pages"; host.insertBefore(sep, th[s.first]);
  });
}

/* ---------------- editor ---------------- */
let edBusy = 0;
async function showPage(i) {
  S.cur = clamp(i, 0, S.pages.length - 1); const my = ++edBusy; const p = S.pages[S.cur]; const many = multi();
  $("pgl").textContent = "Page " + (S.cur + 1) + " of " + S.pages.length + (many ? " · scan " + scanNo(S.img[S.cur].file) : ""); $("isstart").checked = !!p.start; $("isstart").disabled = S.cur === 0;
  $("layout").value = fileOf(S.cur).layout;
  $("scopel").textContent = (p.start ? "every first page" : "every page that is not a first page") + (many ? " of this kind of test" : "");
  document.querySelector('input[name=scope][value="' + (p.boxes ? "one" : "tpl") + '"]').checked = true;
  $("pgnote").textContent = p.boxes ? "This page has its own boxes." : "";
  const tmp = document.createElement("canvas"); await drawPage(tmp, S.cur, 1400); if (my !== edBusy) return;
  const ed = $("edc"); ed.width = tmp.width; ed.height = tmp.height; ed.getContext("2d").drawImage(tmp, 0, 0);
  drawBoxes(); paintThumbs();
}
function drawBoxes() {
  const stage = $("stage"); stage.querySelectorAll(".box").forEach(b => b.remove());
  const st = students(); const mine = st.find(x => x.pages.includes(S.cur)); const tag = mine ? "ID " + mine.m.code : "";
  boxesOf(S.cur).forEach((b0, k) => {
    const b = { x: b0.x, y: b0.y, w: b0.w, h: b0.h }; const d = document.createElement("div"); d.className = "box";
    d.innerHTML = '<span class="lb"></span>' + ["n", "s", "e", "w", "ne", "nw", "se", "sw"].map(h => '<i class="hd ' + h + '" data-h="' + h + '"></i>').join("");
    d.querySelector(".lb").textContent = k === 0 ? tag : "";
    const place = () => { d.style.left = b.x * 100 + "%"; d.style.top = b.y * 100 + "%"; d.style.width = b.w * 100 + "%"; d.style.height = b.h * 100 + "%"; };
    place();
    d.addEventListener("pointerdown", e => {
      e.preventDefault(); const mode = (e.target.dataset && e.target.dataset.h) || "move"; const sr = stage.getBoundingClientRect(); const sx = e.clientX, sy = e.clientY; const o = { x: b.x, y: b.y, w: b.w, h: b.h };
      const MW = .02, MH = .006; d.setPointerCapture(e.pointerId); d.classList.add("drag");
      const mv = ev => {
        const dx = (ev.clientX - sx) / sr.width, dy = (ev.clientY - sy) / sr.height;
        if (mode === "move") { b.x = clamp(o.x + dx, 0, 1 - o.w); b.y = clamp(o.y + dy, 0, 1 - o.h); }
        else {
          if (mode.includes("e")) b.w = clamp(o.w + dx, MW, 1 - o.x);
          if (mode.includes("w")) { const nx = clamp(o.x + dx, 0, o.x + o.w - MW); b.w = o.w + (o.x - nx); b.x = nx; }
          if (mode.includes("s")) b.h = clamp(o.h + dy, MH, 1 - o.y);
          if (mode.includes("n")) { const ny = clamp(o.y + dy, 0, o.y + o.h - MH); b.h = o.h + (o.y - ny); b.y = ny; }
        }
        place();
      };
      const up = () => { d.removeEventListener("pointermove", mv); d.removeEventListener("pointerup", up); d.removeEventListener("pointercancel", up); d.classList.remove("drag"); commitBoxes(); };
      d.addEventListener("pointermove", mv); d.addEventListener("pointerup", up); d.addEventListener("pointercancel", up);
    });
    stage.appendChild(d);
  });
}
function readBoxes() {
  const sr = $("stage").getBoundingClientRect();
  return [...$("stage").querySelectorAll(".box")].map(d => { const r = d.getBoundingClientRect(); const x = clamp((r.left - sr.left) / sr.width, 0, 1), y = clamp((r.top - sr.top) / sr.height, 0, 1); return { x, y, w: clamp(r.width / sr.width, .01, 1 - x), h: clamp(r.height / sr.height, .005, 1 - y) }; });
}
function setBoxes(bx) {
  const p = S.pages[S.cur]; const one = document.querySelector("input[name=scope]:checked").value === "one";
  if (one) p.boxes = bx; else { p.boxes = null; tplOf(S.cur)[p.start ? "first" : "other"] = bx; saveTpl(); }
  $("pgnote").textContent = p.boxes ? "This page has its own boxes." : ""; S.out = null; $("out1").classList.add("hide");
  paintThumbs(); refreshStudents();
}
function commitBoxes() { if (!S.pdf) return; const bx = readBoxes(); if (JSON.stringify(bx) !== JSON.stringify(boxesOf(S.cur))) setBoxes(bx); }
document.querySelectorAll("input[name=scope]").forEach(r => r.onchange = () => { if (r.checked) setBoxes(readBoxes()); });
$("layout").value = S.layout;
// The kind of test decides the standard box positions. Each scan has its own kind; scans of the same kind share positions.
function setKind(f, v) {
  if (!S.layouts[v]) return; S.layout = v; if (S.files[f]) S.files[f].layout = v; saveTpl(); S.out = null; $("out1").classList.add("hide"); $("layout").value = S.img.length ? fileOf(S.cur).layout : v;
  const sel = $("scans").querySelector('tr[data-f="' + f + '"] select'); if (sel) sel.value = v;
  if (S.img.length) { showPage(S.cur); refreshStudents(); }
}
$("layout").onchange = () => setKind(S.img.length ? S.img[S.cur].file : -1, $("layout").value);
$("prev").onclick = () => showPage(S.cur - 1); $("next").onclick = () => showPage(S.cur + 1);
$("isstart").onchange = e => { S.pages[S.cur].start = e.target.checked; showPage(S.cur); refreshStudents(true); };
$("addbox").onclick = () => { const bx = readBoxes(); bx.push({ x: .3, y: .45, w: .4, h: .05 }); setBoxes(bx); drawBoxes(); };
$("rmbox").onclick = () => { const bx = readBoxes(); bx.pop(); setBoxes(bx); drawBoxes(); };
$("resetpg").onclick = () => { S.pages[S.cur].boxes = null; showPage(S.cur); refreshStudents(); };

/* ---------------- students table ---------------- */
let cropTimer = 0, cropRun = 0;
function refreshStudents(rebuild) {
  const st = students(); const many = multi();
  if (rebuild || $("sttab").rows.length !== st.length + 1) {
    $("sttab").innerHTML = "<tr><th>Code</th>" + (many ? "<th>Scan</th>" : "") + "<th>What will be hidden (first page)</th><th>Name (optional)</th><th>Pages</th></tr>" + st.map(s =>
      `<tr data-f="${s.first}"><td class="code"><b>ID ${s.m.code}</b></td>${many ? `<td><i class="dot" style="background:${colorOf(s.file)}"></i>${scanNo(s.file)}</td>` : ""}<td><img alt=""></td><td><input type="text" list="names" placeholder="optional"></td><td>${s.pages[0] + 1}${s.pages.length > 1 ? "–" + (s.pages[s.pages.length - 1] + 1) : ""}</td></tr>`).join("");
    [...$("sttab").rows].slice(1).forEach(tr => { const m = S.meta[tr.dataset.f]; const inp = tr.querySelector("input"); inp.value = m.name || ""; inp.onchange = () => { m.name = inp.value.trim(); S.out = null; $("out1").classList.add("hide"); refreshStudents(); paintThumbs(); drawBoxes(); }; if (m.crop) tr.querySelector("img").src = m.crop; });
  } else [...$("sttab").rows].slice(1).forEach((tr, k) => tr.querySelector("b").textContent = "ID " + st[k].m.code);
  $("stwarn").textContent = st.dups.length ? "Two papers in one scan have the same name. Each student should appear once in a scan." : "";
  $("names").innerHTML = [...new Set([...S.roster.map(p => p.name), ...Object.keys(S.prevNames || {}).map(k => S.prevNames[k])])].map(n => `<option value="${n.replace(/"/g, "&quot;")}">`).join("");
  clearTimeout(cropTimer); cropTimer = setTimeout(() => makeCrops(st), 500);
}
async function makeCrops(st) {
  const my = ++cropRun; const c = document.createElement("canvas"), o = document.createElement("canvas");
  for (const s of st) {
    if (my !== cropRun) return; const b = boxesOf(s.first)[0]; if (!b) { s.m.crop = ""; continue; }
    await drawPage(c, s.first, 2000); if (my !== cropRun) return;
    o.width = Math.max(1, Math.round(b.w * c.width)); o.height = Math.max(1, Math.round(b.h * c.height));
    o.getContext("2d").drawImage(c, b.x * c.width, b.y * c.height, o.width, o.height, 0, 0, o.width, o.height); s.m.crop = o.toDataURL("image/jpeg", .85);
    const tr = $("sttab").querySelector('tr[data-f="' + s.first + '"]'); if (tr) tr.querySelector("img").src = s.m.crop;
  }
}
$("roster").onchange = () => {
  const used = new Set(Object.values(S.prev)); const old = {}; S.roster.forEach(p => old[norm(p.name)] = p.code);
  S.roster = $("roster").value.split(/\n/).map(s => s.trim().replace(/\s+/g, " ")).filter(Boolean).map(name => ({ name, code: S.prev[norm(name)] || old[norm(name)] || null }));
  S.roster.forEach(p => { if (p.code) used.add(p.code); }); S.roster.forEach(p => { if (!p.code) p.code = newCode(used); });
  if (S.pdf) { refreshStudents(); paintThumbs(); }
};
async function readKeys(files) {
  const all = [];
  for (const f of files) { try { const j = JSON.parse(await f.text()); if (j && j.tool === "name-shield" && Array.isArray(j.students)) all.push(...j.students.map(x => Object.assign({}, x, { src: j.source || "" }))); } catch {} }
  return all;
}
$("prevkeys").onchange = async e => {
  const st = await readKeys([...e.target.files]); S.prev = {}; S.prevNames = {};
  st.forEach(s => { if (s.name && s.code) { S.prev[norm(s.name)] = String(s.code); S.prevNames[norm(s.name)] = s.name; } });
  $("prevnote").textContent = Object.keys(S.prev).length + " named students loaded from earlier keys. They keep their codes.";
  $("prevclear").classList.toggle("hide", !e.target.files.length); $("roster").onchange();
};
$("prevclear").onclick = () => { $("prevkeys").value = ""; S.prev = {}; S.prevNames = {}; $("prevnote").textContent = ""; $("prevclear").classList.add("hide"); S.out = null; $("out1").classList.add("hide"); $("roster").onchange(); };

/* ---------------- export ---------------- */
function fitText(ctx, text, maxW, maxH) { let fs = Math.floor(maxH); for (; fs > 6; fs--) { ctx.font = "700 " + fs + "px Helvetica, Arial, sans-serif"; if (ctx.measureText(text).width <= maxW) break; } return fs; }
$("go").onclick = async () => {
  if (S.pdf !== true) return; const st = students(); if (st.dups.length) { $("status1").innerHTML = '<span class="warn">Two papers in one scan have the same name. Fix that first.</span>'; return; }
  const { PDFDocument, StandardFonts, rgb } = PDFLib; const long = +$("qual").value; const bar = $("bar1"); bar.classList.remove("hide"); $("go").disabled = true; $("out1").classList.add("hide");
  try {
    const c = document.createElement("canvas"), o = document.createElement("canvas"); const outs = []; const total = S.pages.length; let done = 0; const created = new Date().toISOString().slice(0, 10);
    for (const f of liveFiles()) {
      const mine = st.filter(s => s.file === f); if (!mine.length) continue; const F = S.files[f]; const out = await PDFDocument.create(); let pos = 0; const rows = [];
      for (const s of mine) {
        const tag = "ID " + s.m.code; const from = pos + 1;
        for (let k = 0; k < s.pages.length; k++) {
          const i = s.pages[k]; $("status1").textContent = "Working on page " + (done + 1) + " of " + total + " …"; bar.firstChild.style.width = (done / total * 100) + "%";
          const size = await drawPage(c, i, long); const ctx = c.getContext("2d"); const bx = boxesOf(i); const W = c.width, H = c.height;
          if (k === 0) { const b = bx[0]; if (b) { o.width = Math.max(1, Math.round(b.w * W)); o.height = Math.max(1, Math.round(b.h * H)); o.getContext("2d").drawImage(c, b.x * W, b.y * H, o.width, o.height, 0, 0, o.width, o.height); s.m.crop = o.toDataURL("image/jpeg", .85); } else s.m.crop = ""; }
          bx.forEach((b, n) => {
            ctx.fillStyle = "#000"; ctx.fillRect(Math.floor(b.x * W), Math.floor(b.y * H), Math.ceil(b.w * W), Math.ceil(b.h * H));
            if (n === 0) { fitText(ctx, tag, b.w * W * .9, b.h * H * .62); ctx.fillStyle = "#fff"; ctx.textBaseline = "middle"; ctx.fillText(tag, b.x * W + b.w * W * .04, b.y * H + b.h * H / 2); }
          });
          const lab = tag + "  ·  page " + (k + 1) + " of " + s.pages.length; const fs = Math.round(H * .0135); ctx.font = "700 " + fs + "px Helvetica, Arial, sans-serif"; const tw = ctx.measureText(lab).width;
          ctx.fillStyle = "#fff"; ctx.fillRect(W * .03 - 4, H * .008 - 2, tw + 8, fs + 6); ctx.fillStyle = "#000"; ctx.textBaseline = "top"; ctx.fillText(lab, W * .03, H * .008 + 1);
          const blob = await new Promise(r => c.toBlob(r, "image/jpeg", .82)); const img = await out.embedJpg(new Uint8Array(await blob.arrayBuffer()));
          out.addPage([size.w, size.h]).drawImage(img, { x: 0, y: 0, width: size.w, height: size.h }); pos++; done++;
        }
        // orig = this student's page numbers in the scan they came from. A student holding a page from another scan has no single original file.
        const same = s.pages.every(p => S.img[p].file === f); const row = { code: s.m.code, name: s.m.name || "", pages: [from, pos], orig: same ? s.pages.map(p => S.img[p].src + 1) : [], crop: s.m.crop || "" }; if (!same) row.mixed = true; rows.push(row);
      }
      out.setTitle("Coded scan"); out.setProducer("Name Shield"); out.setCreator("Name Shield");
      const pdfBytes = await out.save();
      const key = { tool: "name-shield", version: 1, source: F.name, created, note: "Contains student names. Keep on your computer. Do not upload.", students: rows };
      // printable key
      const kd = await PDFDocument.create(); const fnt = await kd.embedFont(StandardFonts.Helvetica), fb = await kd.embedFont(StandardFonts.HelveticaBold); let pg = null, y = 0;
      const sorted = [...rows].sort((a, b) => (a.name || "~").localeCompare(b.name || "~") || a.code.localeCompare(b.code));
      for (let r = 0; r < sorted.length; r++) {
        if (!pg || y < 70) { pg = kd.addPage([612, 792]); pg.drawText("KEY  ·  " + latin(F.name), { x: 40, y: 750, size: 13, font: fb }); pg.drawText("Contains student names. Keep on your computer. Do not upload or share.  " + created, { x: 40, y: 734, size: 9, font: fnt, color: rgb(.75, .2, .15) }); y = 706; }
        const s = sorted[r]; pg.drawText("ID " + s.code, { x: 40, y: y - 4, size: 13, font: fb }); pg.drawText(latin(s.name || ""), { x: 110, y: y - 4, size: 12, font: fnt });
        if (s.crop) { const im = await kd.embedJpg(dataUrlBytes(s.crop)); const sc = Math.min(250 / im.width, 26 / im.height); pg.drawImage(im, { x: 310, y: y - 10, width: im.width * sc, height: im.height * sc }); }
        pg.drawLine({ start: { x: 40, y: y - 14 }, end: { x: 572, y: y - 14 }, thickness: .5, color: rgb(.75, .78, .82) }); y -= 32;
      }
      outs.push({ f, name: F.name, pdf: pdfBytes, key: new TextEncoder().encode(JSON.stringify(key)), keypdf: await kd.save(), pages: pos, students: mine.length });
    }
    S.out = outs; renderOut();
    bar.firstChild.style.width = "100%"; $("status1").innerHTML = '<span class="ok">Done.</span> ' + total + " pages, " + st.length + " students" + (outs.length > 1 ? " in " + outs.length + " scans. Each scan has its own three files. Save them" : ". Save all three") + ", then open " + (outs.length > 1 ? "each coded scan" : "the coded scan") + " and flip through it before you send it.";
    $("out1").classList.remove("hide"); refreshStudents(true);
  } catch (e) { $("status1").innerHTML = '<span class="warn">Something went wrong: ' + (e.message || e) + "</span>"; }
  $("go").disabled = false;
};
function dataUrlBytes(u) { const b = atob(u.split(",")[1]); const a = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; }
function latin(s) { return (s || "").normalize("NFC").replace(/[‘’]/g, "'").replace(/[^\x20-\x7E\xA0-\xFF]/g, "?"); }
const OUTS = [["pdf", "_CODED.pdf", "application/pdf"], ["key", "_KEY.json", "application/json"], ["keypdf", "_KEY.pdf", "application/pdf"]];
function renderOut() {
  const host = $("out1"); host.innerHTML = ""; const many = S.out.length > 1;
  if (many) {
    const all = document.createElement("div"); all.className = "outall"; all.innerHTML = '<button class="btn pri" id="dl_all">Save everything (' + S.out.length * 3 + ' files)</button> <span class="hint">Your browser may ask once if this page may save several files. Only the files ending in <b>_CODED</b> are for sending.</span>'; host.appendChild(all);
    all.querySelector("button").onclick = async () => { for (const o of S.out) for (const [k, ext, type] of OUTS) { download(o[k], o.name + ext, type); await new Promise(r => setTimeout(r, 400)); } };
  }
  S.out.forEach((o, n) => {
    const g = document.createElement("div"); g.className = "outgrp"; const id = n === 0 ? x => ' id="' + x + '"' : () => "";
    g.innerHTML = (many ? "<h3></h3>" : "") + '<div class="out">' +
      '<div class="o send"><h4>Coded scan</h4><p>Names blacked out, a code on every page. <b>This is the file to send.</b> Flip through it first.</p><button class="btn pri dl_pdf"' + id("dl_pdf") + '>Save coded scan</button></div>' +
      '<div class="o keepb"><h4>Key (for this tool)</h4><p>Which code is which student, for this coded scan only. <b>Keep it on this computer. Do not send it.</b> Step 2 needs it.</p><button class="btn keep dl_key"' + id("dl_key") + '>Save key file</button></div>' +
      '<div class="o keepb"><h4>Key (to print or read)</h4><p>The same key as a one-page PDF, for handing papers back. <b>Do not send it.</b></p><button class="btn keep dl_keypdf"' + id("dl_keypdf") + '>Save printable key</button></div></div>';
    if (many) g.querySelector("h3").textContent = "Scan " + scanNo(o.f) + " · " + o.name + " · " + o.students + " student" + (o.students === 1 ? "" : "s") + ", " + o.pages + " pages";
    OUTS.forEach(([k, ext, type]) => g.querySelector(".dl_" + k).onclick = () => download(o[k], o.name + ext, type));
    host.appendChild(g);
  });
}

/* ============================== TAB 2: names back ============================== */
const T2 = { files: [], key: {}, orig: null };
// Every file chosen on this tab can be taken back out: a file input alone gives no way to un-choose.
$("orig2").onchange = async e => { const f = e.target.files[0]; T2.orig = f ? { name: f.name.replace(/\.pdf$/i, ""), bytes: new Uint8Array(await f.arrayBuffer()) } : null; $("originfo2").textContent = f ? "Papers will be added from " + f.name + "." : ""; $("orig2clear").classList.toggle("hide", !f); };
$("orig2clear").onclick = () => { $("orig2").value = ""; T2.orig = null; $("originfo2").textContent = ""; $("orig2clear").classList.add("hide"); };
function showFiles2() {
  const host = $("info2"); host.innerHTML = "";
  T2.files.forEach(f => {
    const chip = document.createElement("span"); chip.className = "chip"; chip.textContent = f.name; const x = document.createElement("button"); x.className = "x"; x.title = "Take this file out"; x.setAttribute("aria-label", "Remove " + f.name); x.textContent = "✕";
    x.onclick = () => { T2.files = T2.files.filter(g => g !== f); showFiles2(); ready2(); }; chip.appendChild(x); host.appendChild(chip);
  });
}
wireDrop($("drop2"), $("file2"), files => { T2.files = files.filter(f => /\.pdf$/i.test(f.name)); showFiles2(); ready2(); });
$("keys2").onchange = async e => {
  const st = await readKeys([...e.target.files]); T2.key = {}; st.forEach(s => T2.key[String(s.code)] = s);
  const n = Object.keys(T2.key).length, named = Object.values(T2.key).filter(s => s.name).length;
  $("keyinfo2").textContent = n ? n + " codes loaded (" + named + " with typed names; the rest will show the student’s own handwriting)." : "No codes found in that file. Choose the .json key this tool saved.";
  $("keys2clear").classList.toggle("hide", !e.target.files.length); ready2();
};
$("keys2clear").onclick = () => { $("keys2").value = ""; T2.key = {}; $("keyinfo2").textContent = ""; $("keys2clear").classList.add("hide"); ready2(); };
// File names that are safe on Mac and Windows.
function safeName(s) { return [...(s || "").normalize("NFC")].map(c => (c.charCodeAt(0) < 32 || '/\\:*?"<>|'.includes(c)) ? " " : c).join("").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "").slice(0, 80) || "student"; }
// A plain .zip (no compression; PDFs are already compressed). files: [{ name, data: Uint8Array }]
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(d) { let c = 0xFFFFFFFF; for (let i = 0; i < d.length; i++) c = CRC[(c ^ d[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function zipStore(files) {
  const enc = new TextEncoder(); const now = new Date(); const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1), date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [], central = []; let off = 0;
  for (const f of files) {
    const nm = enc.encode(f.name), crc = crc32(f.data), n = f.data.length; const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true); h.setUint16(10, time, true); h.setUint16(12, date, true); h.setUint32(14, crc, true); h.setUint32(18, n, true); h.setUint32(22, n, true); h.setUint16(26, nm.length, true); h.setUint16(28, 0, true);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true); c.setUint16(12, time, true); c.setUint16(14, date, true); c.setUint32(16, crc, true); c.setUint32(20, n, true); c.setUint32(24, n, true); c.setUint16(28, nm.length, true); c.setUint32(42, off, true);
    parts.push(new Uint8Array(h.buffer), nm, f.data); central.push(new Uint8Array(c.buffer), nm); off += 30 + nm.length + n;
  }
  const csize = central.reduce((a, x) => a + x.length, 0); const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, csize, true); e.setUint32(16, off, true);
  const all = [...parts, ...central, new Uint8Array(e.buffer)]; const out = new Uint8Array(all.reduce((a, x) => a + x.length, 0)); let p = 0; for (const x of all) { out.set(x, p); p += x.length; } return out;
}
function ready2() { $("go2").disabled = !(T2.files.length && Object.keys(T2.key).length); }
const IDRE = /^ID[\s\u00a0]?(\d{3})$/;
$("go2").onclick = async () => {
  const { PDFDocument, StandardFonts, rgb } = PDFLib; const bar = $("bar2"); bar.classList.remove("hide"); $("go2").disabled = true; $("out2").innerHTML = ""; let done = 0;
  for (const file of T2.files) {
    $("status2").textContent = "Working on " + file.name + " …";
    try {
      const bytes = new Uint8Array(await file.arrayBuffer()); const src = await openPdf(bytes.slice()); const hits = []; const missing = new Set(), found = new Set(); let typed = 0;
      for (let i = 1; i <= src.numPages; i++) {
        const tc = await (await src.getPage(i)).getTextContent(); typed += tc.items.filter(it => it.str && it.str.trim()).length;
        // horizontal text pieces, in reading order. Some PDFs split "ID 123" into several pieces, so pieces on one line are tried together.
        const its = tc.items.filter(it => it.str && Math.abs(it.transform[1]) <= .01 && Math.abs(it.transform[2]) <= .01).map(it => ({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width, fs: Math.hypot(it.transform[0], it.transform[1]) || it.height }));
        const used = new Set();
        for (let a = 0; a < its.length; a++) {
          if (used.has(a) || !its[a].str.trim()) continue; let str = "", last = null, m = null, b = a;
          for (; b < its.length && b < a + 8; b++) {
            const t = its[b]; if (last && (Math.abs(t.y - last.y) > last.fs * .3 || t.x < last.x + last.w - last.fs * .3 || t.x > last.x + last.w + last.fs * .6)) break;
            str += t.str; last = t; m = IDRE.exec(str.trim()); if (m || !/^I?D?[\s\u00a0]?\d{0,3}$/.test(str.trim())) break;
          }
          if (!m) continue;
          for (let k = a; k <= b; k++) used.add(k);
          if (!T2.key[m[1]]) { missing.add(m[1]); continue; }
          const f = its[a], fs = f.fs, x = f.x, y = f.y, w = last.x + last.w - f.x; let L = 30, R = null;
          its.forEach((o, k) => { if ((k >= a && k <= b) || !o.str.trim() || Math.abs(o.y - y) > fs * .6) return; if (o.x >= x + w - 1) R = R === null ? o.x : Math.min(R, o.x); else if (o.x + o.w <= x + 1) L = Math.max(L, o.x + o.w); });
          hits.push({ page: i - 1, code: m[1], x, y, w, fs, L, R }); found.add(m[1]);
        }
        bar.firstChild.style.width = ((done + i / src.numPages) / T2.files.length * 100) + "%";
      }
      const doc = await PDFDocument.load(bytes); const fb = await doc.embedFont(StandardFonts.HelveticaBold); const pages = doc.getPages(); const imgs = {};
      for (const h of hits) {
        const pg = pages[h.page]; const s = T2.key[h.code]; const pw = pg.getWidth(); let im = null, natW, natH = h.fs, txt = "";
        if (s.name) { txt = latin(s.name); natW = fb.widthOfTextAtSize(txt, h.fs); }
        else if (s.crop) { im = imgs[h.code] || (imgs[h.code] = await doc.embedJpg(dataUrlBytes(s.crop))); natH = h.fs * 1.9; natW = im.width * natH / im.height; }
        else continue;
        // where the name can go: left-aligned at the code, centered on it, or right-aligned to its right edge
        const cx = h.x + h.w / 2, right = h.x + h.w; let x, room;
        if (h.R !== null) { x = h.x; room = h.R - h.x - h.fs * .3; }                                   // text follows the code on this line
        else if (Math.abs(cx - pw / 2) < pw * .02 && h.L <= 31) { room = pw - 60; x = null; }             // the code is centered on the page
        else if (h.x + natW <= pw - 30) { x = h.x; room = pw - 30 - h.x; }                               // fits to the right
        else { room = right - h.L - h.fs * .3; x = "right"; }                                            // right-aligned (headers)
        const k = Math.min(1, Math.max(.35, room / natW)); const ww = natW * k, hh = natH * k, fs = h.fs * k;
        if (x === null) x = cx - ww / 2; else if (x === "right") x = right - ww;
        const x0 = Math.min(x, h.x) - 1.5, x1 = Math.max(x + ww, right) + 1.5;
        pg.drawRectangle({ x: x0, y: h.y - h.fs * .28, width: x1 - x0, height: h.fs * 1.24, color: rgb(1, 1, 1) });
        if (im) pg.drawImage(im, { x, y: h.y - hh * .2, width: ww, height: hh });
        else pg.drawText(txt, { x, y: h.y, size: fs, font: fb, color: rgb(.08, .08, .08) });
      }
      let outBytes = await doc.save(); let name = file.name.replace(/\.pdf$/i, "") + "_NAMED.pdf"; let extra = ""; const namedBytes = outBytes; let papers = null;
      // which student each feedback page belongs to: the first code found on the page, or the same as the page before
      const pageCode = []; for (let i = 0; i < pages.length; i++) { const h = hits.find(x => x.page === i); pageCode[i] = h ? h.code : (i ? pageCode[i - 1] : null); }
      if (T2.orig) {
        const od = await PDFDocument.load(T2.orig.bytes, { ignoreEncryption: true }); const on = od.getPageCount(); const codes = [...found];
        const maxPg = Math.max(0, ...codes.map(c => (T2.key[c].pages || [0, 0])[1])); const srcs = new Set(codes.map(c => T2.key[c].src || ""));
        if (!codes.length) extra = ' <span class="warn">No papers were added because no codes were found.</span>';
        else if (Object.values(T2.key).some(k => srcs.has(k.src || "") && k.mixed)) extra = ' <span class="warn">No papers were added: in this key one student has pages from two different scans, so the papers cannot be matched to a single original scan.</span>';
        else if (maxPg > on || [...Object.values(T2.key)].filter(k => srcs.has(k.src || "")).some(k => (k.pages || [0, 0])[1] > on) || Math.max(0, ...Object.values(T2.key).filter(k => srcs.has(k.src || "")).map(k => (k.pages || [0, 0])[1])) !== on)
          extra = ' <span class="warn">No papers were added: that scan has ' + on + " pages, which does not match the scan this key was made from. Choose the same scan you made the coded copy from.</span>";
        else {
          papers = { od, on }; const named = await PDFDocument.load(outBytes); const out = await PDFDocument.create(); let i = 0, n = 0;
          while (i < pages.length) {
            let j = i; while (j + 1 < pages.length && pageCode[j + 1] === pageCode[i]) j++;
            const idx = []; for (let k = i; k <= j; k++) idx.push(k); (await out.copyPages(named, idx)).forEach(pg => out.addPage(pg)); let cnt = idx.length; let last = out.getPage(out.getPageCount() - 1);
            const st = pageCode[i] && T2.key[pageCode[i]];
            if (st && st.pages && !st.mixed) { let pi = []; for (let k = st.pages[0]; k <= st.pages[1]; k++) pi.push(k - 1); if (Array.isArray(st.orig) && st.orig.length && st.orig.every(k => k >= 1 && k <= on)) pi = st.orig.map(k => k - 1); (await out.copyPages(od, pi)).forEach(pg => out.addPage(pg)); cnt += pi.length; n++; last = out.getPage(out.getPageCount() - 1); }
            if ($("pad2").checked && cnt % 2) out.addPage([last.getWidth(), last.getHeight()]);
            i = j + 1;
          }
          outBytes = await out.save(); name = file.name.replace(/\.pdf$/i, "") + "_NAMED_with_papers.pdf";
          extra = " Papers added for " + n + " student" + (n === 1 ? "" : "s") + "." + ([...srcs].some(x => x && x !== T2.orig.name) ? ' <span class="warn">The scan’s file name is different from the one this key was made from. Check that the first student’s paper is really theirs.</span>' : "");
        }
      }
      const o = document.createElement("div"); o.className = "o send";
      // A file with no typed text at all holds only pictures of pages, so no code in it can be read. The usual one is the coded scan from step 1
      // (this tool stamps it as its producer): its codes are painted into the page pictures. Say so, and offer nothing to save.
      if (!typed) {
        let coded = false; try { coded = ((await src.getMetadata()).info || {}).Producer === "Name Shield"; } catch {}
        o.className = "o"; o.innerHTML = "<h4></h4><p class='warn'></p><p></p>"; o.querySelector("h4").textContent = file.name;
        o.querySelector(".warn").textContent = coded ? "This is the coded scan itself, so there are no codes here to replace." : "This file has no typed text, only pictures of pages, so the codes in it cannot be read.";
        o.lastChild.textContent = coded ? "Its codes are part of the page pictures. Choose the files that came back instead: typed feedback that says ID 123 where a name would go. For the papers with their names, use your original scan; the printable key lists each code beside its name."
          : "This step needs a PDF whose ID 123 codes are typed text, not a scan or a photo of a page. If this came back as pictures, ask for it as a typed PDF, or match the codes by hand with the printable key.";
        $("out2").appendChild(o); done++; continue;
      }
      o.innerHTML = "<h4></h4><p>" + hits.length + " name" + (hits.length === 1 ? "" : "s") + " placed for " + found.size + " student" + (found.size === 1 ? "" : "s") + "." + (missing.size ? ' <span class="warn">Codes not in your key: ' + [...missing].join(", ") + ".</span>" : "") + (hits.length ? "" : ' <span class="warn">No “ID 123” codes were found in this file.</span>') + extra + '</p><button class="btn pri">Save</button>';
      o.querySelector("h4").textContent = name; o.querySelector("button").onclick = () => download(outBytes, name, "application/pdf"); $("out2").appendChild(o);
      // One PDF for each student, all in one .zip: that student's pages from this file and, if an original scan was chosen and it matched, their own paper behind them.
      if ($("split2").checked && hits.length) {
        $("status2").textContent = "Making one file per student from " + file.name + " …";
        const named = await PDFDocument.load(namedBytes); const groups = new Map();
        pageCode.forEach((c, i) => { const k = c || ""; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); });
        const base = file.name.replace(/\.pdf$/i, "").replace(/[_ -]?CODED/i, "").replace(/^[_ -]+|[_ -]+$/g, "") || "feedback"; const used = new Set(), entries = []; let byCode = 0, withPaper = 0;
        for (const [code, idx] of groups) {
          const st = code && T2.key[code]; const one = await PDFDocument.create(); (await one.copyPages(named, idx)).forEach(pg => one.addPage(pg));
          if (papers && st && st.pages && !st.mixed) {
            let pi = []; for (let k = st.pages[0]; k <= st.pages[1]; k++) pi.push(k - 1); if (Array.isArray(st.orig) && st.orig.length && st.orig.every(k => k >= 1 && k <= papers.on)) pi = st.orig.map(k => k - 1);
            (await one.copyPages(papers.od, pi)).forEach(pg => one.addPage(pg)); withPaper++;
          }
          one.setProducer("Name Shield"); one.setCreator("Name Shield");
          const who = !code ? "Pages with no code" : (st && st.name ? st.name : "ID " + code); if (code && !(st && st.name)) byCode++;
          let fn = safeName(who) + " - " + base + ".pdf"; if (used.has(fn.toLowerCase())) fn = safeName(who) + " (ID " + code + ") - " + base + ".pdf"; used.add(fn.toLowerCase());
          entries.push({ name: fn, data: await one.save() });
        }
        const zip = zipStore(entries); const zname = base + "_by_student.zip"; const z = document.createElement("div"); z.className = "o keepb";
        z.innerHTML = "<h4></h4><p>" + entries.length + " files, one for each student" + (papers ? ", each with that student’s paper behind the feedback" + (withPaper < entries.length ? " (" + withPaper + " of " + entries.length + ")" : "") : "") + ". Each file is named after its student."
          + (byCode ? ' <span class="warn">' + byCode + " " + (byCode === 1 ? "is" : "are") + " named by code because the key has no typed name for " + (byCode === 1 ? "that student" : "those students") + ".</span>" : "")
          + ' Send each file only to its own student.</p><button class="btn keep">Save all as one .zip</button>';
        z.querySelector("h4").textContent = zname; z.querySelector("button").onclick = () => download(zip, zname, "application/zip"); $("out2").appendChild(z);
      }
    } catch (e) { const o = document.createElement("div"); o.className = "o"; o.innerHTML = "<h4></h4><p class='warn'>Could not process this file: " + (e.message || e) + "</p>"; o.querySelector("h4").textContent = file.name; $("out2").appendChild(o); }
    done++;
  }
  bar.firstChild.style.width = "100%"; $("status2").innerHTML = '<span class="ok">Done.</span> These files contain names again, so keep them on this computer.'; $("go2").disabled = false;
};
