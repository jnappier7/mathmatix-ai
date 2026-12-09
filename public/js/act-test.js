/**
 * ACT Math Practice Test — student-facing runner.
 *
 * Self-contained: builds its own DOM + styles on first open, so it has no
 * dependency on pre-existing markup. Drives the /api/act-test rail
 * (start → problem → save-answer → complete) built in routes/actTest.js.
 *
 * Navigation matches the real ACT: within the timed section the student moves
 * freely (Back/Next + a question palette), changes answers, and flags
 * questions for review; nothing is graded until the test is submitted or time
 * expires. Answers save on click, so navigation never loses work.
 *
 * Open with window.openActTest(). Timed (50 min), 45 items (the enhanced-ACT
 * math blueprint — seeds/act-math-blueprint.json is authoritative), results screen
 * shows the scaled 1–36 estimate + a per-category breakdown (the diagnostic
 * that seeds the boot-camp plan).
 *
 * GUEST MODE (public/act-practice-test.html, no account): the same runner
 * against /api/act-practice, owned by a bearer token kept in localStorage.
 * The results show the score and categories; WHICH questions were missed is
 * locked behind signup. When that browser next opens chat.html signed in,
 * claimGuestTest() attaches the test to the account (/api/act-test/claim) and
 * shows the full results, leading into the ACT boot camp review of the misses.
 */
(function () {
  'use strict';

  const CSS = `
  .actt-overlay{position:fixed;inset:0;background:rgba(20,16,40,.88);z-index:10000;display:flex;align-items:center;justify-content:center;gap:16px;flex-wrap:wrap;padding:16px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
  .actt-card{background:#fff;color:#1b1b2b;flex:1 1 600px;max-width:900px;height:100%;max-height:100%;border-radius:16px;box-shadow:0 24px 70px rgba(30,20,70,.35);display:flex;flex-direction:column;overflow:hidden}
  .actt-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;background:linear-gradient(135deg,#667eea,#764ba2);color:#fff}
  .actt-title{font-weight:700;font-size:15px;display:flex;align-items:center;gap:8px}
  .actt-timer{font-variant-numeric:tabular-nums;font-weight:700;font-size:14px;background:rgba(255,255,255,.18);padding:4px 10px;border-radius:8px}
  .actt-timer.low{background:#e5484d}
  .actt-x{background:transparent;border:0;color:#fff;font-size:20px;cursor:pointer;line-height:1;opacity:.9}
  .actt-progwrap{padding:10px 18px 0}
  .actt-progrow{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12px;color:#777;margin-bottom:6px}
  /* Non-blocking save state: "Saving…", "Saved", "Not saved — retrying". */
  .actt-save{flex:1;min-width:0;text-align:center;font-size:11.5px;color:#8a83a8;min-height:1em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:opacity .3s}
  .actt-save.retry{color:#b4570f;font-weight:600}
  .actt-save.done{opacity:0}
  /* Loading the next question: the old one is hidden (never answerable
     under the new number) and its controls are disabled. */
  .actt-body.actt-busy>*{visibility:hidden}
  .actt-body.actt-busy>.actt-loading{visibility:visible}
  .actt-body{position:relative}
  .actt-loading{position:absolute;left:0;right:0;top:0;padding:40px 18px;text-align:center;color:#777;opacity:0;transition:opacity .2s}
  .actt-loading.show{opacity:1}
  .actt-retrybox{padding:36px 18px;text-align:center;color:#555;line-height:1.5}
  .actt-bar{height:6px;background:#ece9f5;border-radius:3px;overflow:hidden}
  .actt-fill{height:100%;background:linear-gradient(90deg,#667eea,#764ba2);width:0;transition:width .25s}
  .actt-body{padding:18px;overflow-y:auto}
  .actt-fig{display:flex;justify-content:center;margin:2px 0 14px}
  .actt-fig svg{background:#faf9ff;border:1px solid #efedf8;border-radius:10px;padding:8px}
  /* A laptop is short too: at 1366x800 a tall figure pushed choice D below the
     fold. Cap it by the window's height; a click still opens it full size. */
  .actt-fig svg{max-height:34vh;width:auto;max-width:100%}
  /* Tap a figure to see it full size (a phone caps it at ~160px tall). */
  .actt-figwrap{display:inline-flex;flex-direction:column;align-items:flex-end;gap:4px;max-width:100%}
  .actt-fig svg{cursor:zoom-in}
  .actt-figzoom{display:inline-flex;align-items:center;gap:4px;border:1px solid #d9d2f0;border-radius:8px;background:rgba(255,255,255,.92);color:#4d3577;font:600 12px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;padding:5px 8px;cursor:pointer}
  .actt-zoom{position:fixed;inset:0;z-index:10003;background:rgba(14,10,30,.9);display:flex;align-items:center;justify-content:center;padding:16px;cursor:zoom-out}
  .actt-zoom-panel{position:relative;background:#fff;border-radius:14px;padding:44px 14px 14px;max-width:min(96vw,900px);max-height:92vh;display:flex;cursor:default}
  .actt-zoom-panel svg{width:min(90vw,860px);height:auto;max-height:84vh}
  .actt-zoom-x{position:absolute;top:8px;right:8px;width:36px;height:36px;border-radius:50%;border:0;background:#f1eefb;color:#2b2547;font-size:22px;line-height:36px;cursor:pointer}
  .actt-q{font-size:17px;line-height:1.5;margin:4px 0 16px;white-space:pre-wrap}
  .actt-opts{display:flex;flex-direction:column;gap:8px}
  .actt-opt{display:flex;align-items:center;gap:12px;padding:12px 14px;border:2px solid #e7e4f1;border-radius:11px;cursor:pointer;font-size:15px;background:#fff;text-align:left;transition:all .12s}
  .actt-opt:hover{border-color:#b9aef0;background:#faf9ff}
  .actt-opt.sel{border-color:#764ba2;background:#f3efff;box-shadow:0 0 0 3px rgba(118,75,162,.12)}
  .actt-optlab{flex:0 0 26px;height:26px;border-radius:50%;display:grid;place-items:center;font-weight:700;font-size:13px;background:#ece9f5;color:#555}
  .actt-opt.sel .actt-optlab{background:#764ba2;color:#fff}
  .actt-foot{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;padding:14px 18px;border-top:1px solid #eee;margin-top:auto}
  .actt-nw{white-space:nowrap}
  .actt-mat{display:inline-flex;vertical-align:middle;position:relative;margin:3px 6px;padding:3px 8px;white-space:nowrap}
  .actt-mat::before,.actt-mat::after{content:"";position:absolute;top:0;bottom:0;width:6px;border:2px solid currentColor}
  .actt-mat::before{left:0;border-right:0}
  .actt-mat::after{right:0;border-left:0}
  .actt-det::before,.actt-det::after{width:0;border-width:0 0 0 2px}
  .actt-matg{display:inline-grid;column-gap:14px;row-gap:3px;text-align:center;font-variant-numeric:tabular-nums}
  .actt-matc2{grid-template-columns:auto auto}.actt-matc3{grid-template-columns:auto auto auto}.actt-matc4{grid-template-columns:auto auto auto auto}
  .actt-table{border-collapse:collapse;margin:10px 0 4px;font-size:15px;white-space:normal}
  .actt-table th,.actt-table td{border:1px solid #d9d5e8;padding:5px 12px;text-align:center}
  .actt-table thead th,.actt-table tbody th{background:#f3f1fa;font-weight:600}
  .actt-btn{appearance:none;border:0;border-radius:10px;padding:11px 20px;font-weight:600;font-size:14px;cursor:pointer}
  .actt-next{background:linear-gradient(135deg,#667eea,#764ba2);color:#fff}
  .actt-next:disabled{opacity:.5;cursor:not-allowed}
  .actt-skip{background:#f1f0f7;color:#666}
  .actt-skip:disabled{opacity:.45;cursor:not-allowed}
  .actt-flagbtn.on{background:#fdeaea;color:#c0392b}
  .actt-pal{display:none;flex-wrap:wrap;gap:6px;padding:12px 18px 2px;flex:0 0 auto}
  .actt-pal.open{display:flex}
  .actt-cell{position:relative;width:36px;height:32px;border:2px solid #e7e4f1;border-radius:8px;background:#fff;font-size:12px;font-weight:700;color:#666;cursor:pointer;padding:0}
  .actt-cell.ans{background:#f3efff;border-color:#a58fd8;color:#4d3577}
  .actt-cell.cur{border-color:#764ba2;box-shadow:0 0 0 3px rgba(118,75,162,.25)}
  .actt-cell.flag{border-color:#e5484d}
  .actt-cell.flag::after{content:"⚑";position:absolute;top:-9px;right:-7px;font-size:13px;line-height:16px;width:16px;height:16px;border-radius:50%;background:#fff;color:#e5484d;box-shadow:0 0 0 1px #f3c4c5}
  .actt-legend{display:flex;gap:14px;justify-content:center;font-size:12px;color:#888;margin:10px 0 2px}
  .actt-center{padding:40px 18px;text-align:center;color:#555}
  .actt-range{font-size:13px;font-weight:600;color:#6b5ca5;margin:2px 0 4px}
  .actt-route{font-size:12.5px;color:#5b5480;max-width:420px;margin:4px auto 0;line-height:1.4}
  .actt-score{font-size:64px;font-weight:800;background:linear-gradient(135deg,#667eea,#764ba2);-webkit-background-clip:text;background-clip:text;color:transparent;line-height:1}
  .actt-scorelab{font-size:13px;color:#888;letter-spacing:.06em;text-transform:uppercase;margin-top:4px}
  .actt-sub{color:#666;margin:10px 0 20px;font-size:14px}
  .actt-cat{display:flex;align-items:center;gap:10px;margin:8px 0;font-size:13px}
  .actt-catname{flex:0 0 200px;text-align:right;color:#555;text-transform:capitalize}
  .actt-catbar{flex:1;height:9px;background:#ece9f5;border-radius:5px;overflow:hidden;display:block}
  .actt-catfill{display:block;height:100%;background:linear-gradient(90deg,#667eea,#764ba2)}
  .actt-catpct{flex:0 0 54px;text-align:left;color:#777;font-variant-numeric:tabular-nums}
  .actt-trend{font-size:20px;font-weight:800;color:#764ba2;text-align:center;letter-spacing:.02em}
  .actt-cmp{display:flex;align-items:center;gap:10px;margin:8px 0;font-size:13px}
  .actt-cmpname{flex:0 0 180px;text-align:right;color:#555;text-transform:capitalize}
  .actt-cmpval{flex:1;color:#333;font-variant-numeric:tabular-nums}
  .actt-delta{flex:0 0 62px;text-align:center;font-weight:700;font-size:11px;padding:2px 6px;border-radius:20px;font-variant-numeric:tabular-nums}
  .actt-up{background:#e4f6ea;color:#1a7f43}
  .actt-down{background:#fdeaea;color:#c0392b}
  .actt-same{background:#eee;color:#888}
  .actt-err{color:#c0392b;padding:24px;text-align:center}
  .actt-hbtn{font-size:14px;font-weight:600;padding:2px 8px;border:1px solid rgba(255,255,255,.5);border-radius:8px}
  .actt-desmos{display:none;flex:1 1 420px;max-width:560px;height:100%;max-height:100%;flex-direction:column;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 24px 70px rgba(30,20,70,.35)}
  .actt-desmos.open{display:flex}
  /* Side by side whenever it is open: wrapping would drop it below the question. */
  .actt-overlay.actt-desmos-on{flex-wrap:nowrap}
  .actt-overlay.actt-desmos-on .actt-card{min-width:0}
  .actt-desmos-head{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;background:linear-gradient(135deg,#667eea,#764ba2);color:#fff;font-weight:700;font-size:14px}
  .actt-desmos-x{background:transparent;border:0;color:#fff;font-size:20px;line-height:1;cursor:pointer}
  .actt-desmos-body{flex:1;min-height:0;position:relative}
  .actt-gi{max-width:420px}
  .actt-gilab{display:block;font-size:13px;font-weight:600;color:#555;margin:0 0 6px}
  .actt-gin{width:9.5em;font-size:22px;font-weight:600;font-variant-numeric:tabular-nums;letter-spacing:.04em;padding:10px 12px;border:2px solid #cfc8ea;border-radius:10px;background:#fff;color:inherit}
  .actt-gin:focus{outline:none;border-color:#764ba2;box-shadow:0 0 0 3px rgba(118,75,162,.15)}
  .actt-giprev{min-height:44px;display:flex;align-items:center;gap:6px;margin:10px 0 6px;font-size:15px}
  .actt-gimuted{color:#999;font-size:13px}
  .actt-giwarn{color:#b4570f;font-size:13px}
  .actt-frac{display:inline-flex;flex-direction:column;align-items:center;vertical-align:middle;margin:0 2px;font-size:15px;line-height:1.15}
  .actt-frac>span:first-child{border-bottom:1.5px solid currentColor;padding:0 3px}
  .actt-girules{font-size:13px;color:#555;margin-top:4px}
  .actt-girules summary{cursor:pointer;color:#764ba2;font-weight:600}
  .actt-girules ul{margin:8px 0 0;padding-left:18px;line-height:1.55}
  /* The reference sheet floats over the test (like Bluebook's), so opening
     it never pushes the question or the choices off screen. */
  .actt-refpanel{position:fixed;z-index:10002;top:72px;right:24px;width:min(460px,calc(100vw - 32px));max-height:calc(100dvh - 150px);display:flex;flex-direction:column;border:1px solid #d9d2f0;border-radius:14px;background:#fff;color:#1b1b2b;box-shadow:0 18px 50px rgba(30,20,70,.35);font-size:13px;line-height:1.45}
  .actt-refpanel[hidden]{display:none}
  .actt-refhead{display:flex;align-items:center;justify-content:space-between;padding:8px 10px 8px 14px;border-bottom:1px solid #eee;font-weight:700;font-size:14px;cursor:move;touch-action:none;user-select:none}
  .actt-refx{width:32px;height:32px;border:0;border-radius:50%;background:#f1eefb;color:#2b2547;font-size:20px;line-height:32px;cursor:pointer}
  .actt-refbody{padding:12px 14px;overflow-y:auto}
  .actt-refgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(128px,1fr));gap:12px 14px}
  .actt-refgrid figure{margin:0;text-align:center}
  .actt-refgrid svg{display:block;margin:0 auto 4px;width:112px;height:auto;overflow:visible}
  .actt-refgrid svg .s{fill:none;stroke:currentColor;stroke-width:1.6}
  .actt-refgrid svg .d{fill:none;stroke:currentColor;stroke-width:1.2;stroke-dasharray:4 3}
  .actt-refgrid svg text{fill:currentColor;font:italic 13px Georgia,"Times New Roman",serif}
  .actt-refgrid svg text.n{font-style:normal;font-size:11px}
  .actt-refgrid figcaption{font-size:12.5px}
  .actt-reffacts{margin-top:12px;color:#666}
  /* Five minutes left: said out loud (role=alert), not just a color change. */
  .actt-timewarn{display:flex;align-items:center;gap:10px;padding:9px 14px;background:#fff4e0;color:#7a4300;font-size:13.5px;font-weight:600;border-bottom:1px solid #f0d9b4}
  .actt-timewarn[hidden]{display:none}
  .actt-timewarn span{flex:1}
  .actt-timewarn button{border:0;background:transparent;color:inherit;font-size:18px;cursor:pointer;line-height:1}
  /* Leave-the-test confirmation, drawn inside the overlay. */
  .actt-confirm{position:fixed;inset:0;z-index:10004;background:rgba(14,10,30,.6);display:flex;align-items:center;justify-content:center;padding:16px}
  .actt-confirm-card{background:#fff;color:#1b1b2b;border-radius:14px;max-width:420px;width:100%;padding:20px 20px 16px;box-shadow:0 24px 70px rgba(30,20,70,.4)}
  .actt-confirm-card h2{margin:0 0 8px;font-size:18px}
  .actt-confirm-card p{margin:0 0 16px;line-height:1.5;font-size:14px;color:#444}
  .actt-confirm-btns{display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap}
  .actt-resume-note{margin:0 0 10px;font-size:13.5px;color:#5b5480;line-height:1.45}
  /* "Not a reliable estimate": a rushed attempt's score, muted. */
  .actt-score.rushed{font-size:40px;background:none;color:#9a94b5;-webkit-text-fill-color:#9a94b5}
  .actt-rushed{max-width:420px;margin:8px auto 0;font-size:13.5px;font-weight:600;color:#7a4300;background:#fff4e0;border:1px solid #f0d9b4;border-radius:10px;padding:8px 12px;line-height:1.45}
  .actt-gihint{color:#b4570f;font-size:13px;font-weight:600;margin:0 0 6px}
  .actt-gihint:empty{display:none}
  /* Desmos sheet's drag handle (phones). */
  .actt-desmos-grip{display:none}
  .actt-lock{display:grid;max-width:520px;margin:22px auto 0;border:2px solid #e2dcf6;border-radius:14px;overflow:hidden;background:#faf9ff}
  /* Rows and message share one grid cell, so the card is as tall as the
     taller of the two and the message can never spill out of it. */
  .actt-lockrows,.actt-lockover{grid-area:1/1}
  .actt-lockrows{padding:10px 16px;filter:blur(5px);opacity:.55;pointer-events:none;user-select:none}
  .actt-lockrow{height:12px;border-radius:6px;background:#d9d2f0;margin:10px 0}
  .actt-lockover{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:18px 16px;text-align:center;background:rgba(250,249,255,.55)}
  .actt-lockh{font-size:17px;font-weight:800;color:#3a3160}
  .actt-lockp{font-size:13.5px;color:#5b5480;line-height:1.45;max-width:400px}
  .actt-overlay a.actt-cta{display:inline-block;text-decoration:none;color:#fff;background:linear-gradient(135deg,#667eea,#764ba2);padding:12px 22px;border-radius:11px;font-weight:700;font-size:15px}
  .actt-cta2{font-size:13px;color:#5b5480}
  .actt-cta2 a{color:#764ba2;font-weight:600}
  @media (prefers-color-scheme:dark){
    .actt-card{background:#1c1a2b;color:#ece9f7}
    .actt-opt{background:#211e32;border-color:#302c45;color:#ece9f7}
    .actt-opt:hover{background:#26233a}
    .actt-opt.sel{background:#2b2547;border-color:#9a80ff}
    .actt-optlab{background:#302c45;color:#cbc7e0}
    .actt-foot{border-color:#2d2a40}
    .actt-skip{background:#26233a;color:#cbc7e0}
    .actt-flagbtn.on{background:#3a1c1c;color:#ff8a8a}
    .actt-cell{background:#211e32;border-color:#302c45;color:#cbc7e0}
    .actt-cell.ans{background:#2b2547;border-color:#9a80ff;color:#d9d2f5}
    .actt-cell.cur{border-color:#9a80ff;box-shadow:0 0 0 3px rgba(154,128,255,.3)}
    .actt-bar,.actt-catbar{background:#2d2a40}
    .actt-catname{color:#b7b3cc}
    .actt-cmpname{color:#b7b3cc}.actt-cmpval{color:#d7d3ea}
    .actt-up{background:#183a27;color:#63d391}.actt-down{background:#3a1c1c;color:#ff8a8a}.actt-same{background:#2d2a40;color:#9a96b2}
    .actt-lock{background:#211e32;border-color:#302c45}
    .actt-lockrow{background:#3a3555}
    .actt-lockover{background:rgba(28,26,43,.6)}
    .actt-lockh{color:#ece9f7}.actt-lockp,.actt-cta2{color:#b7b3cc}.actt-cta2 a{color:#b9a6ff}
    .actt-gin{background:#211e32;border-color:#3d3858}
    .actt-gilab,.actt-girules{color:#cbc7e0}.actt-girules summary{color:#b9a6ff}
    .actt-refpanel{background:#1c1a2b;border-color:#302c45;color:#ece9f7}.actt-refhead{border-color:#2d2a40}.actt-refx{background:#2b2547;color:#ece9f7}.actt-reffacts{color:#b7b3cc}
    .actt-timewarn,.actt-rushed{background:#3a2a12;color:#f5c27a;border-color:#5a4220}
    .actt-confirm-card{background:#1c1a2b;color:#ece9f7}.actt-confirm-card p{color:#cbc7e0}
    .actt-resume-note{color:#b7b3cc}
    .actt-gihint{color:#f0a868}
    .actt-giwarn{color:#f0a868}
    .actt-route{color:#b7b3cc}
    .actt-figzoom{background:rgba(33,30,50,.92);border-color:#3d3858;color:#d9d2f5}
    /* A stem's data table: the light header ground would leave the dark
       theme's pale text unreadable on it (owner report, 2026-10-12). */
    .actt-table th,.actt-table td{border-color:#4a4566}
    .actt-table thead th,.actt-table tbody th{background:#2f2a4a;color:#f4f2fb}
  }
  @media (max-width:700px){
    /* The test takes the whole phone screen: edge to edge, no rounded card. */
    .actt-overlay{padding:0}
    /* The calculator is a bottom sheet on phones (css/mm-calculator.css):
       leave room under the question so it can scroll clear of the sheet. */
    .actt-overlay:has(.mmc-dock.is-open) .actt-body{padding-bottom:60dvh}
    /* Desmos as a bottom sheet on phones that stops ABOVE the Back / Flag /
       Questions / Next bar — it used to cover 471 of 812px including the
       nav (QA, 2026-10-13). Its height is draggable from the grip; the
       question scrolls clear of it. --actt-foot-h / --actt-sheet-h are set
       by the runner (_layoutDesmosSheet). */
    .actt-desmos{position:fixed;left:0;right:0;bottom:var(--actt-foot-h,60px);height:var(--actt-sheet-h,45dvh);max-width:none;border-radius:14px 14px 0 0;z-index:2;box-shadow:0 -8px 30px rgba(30,20,70,.3)}
    .actt-overlay.actt-desmos-on .actt-body{padding-bottom:calc(var(--actt-sheet-h,45dvh) + 8px)}
    .actt-desmos-grip{display:block;width:44px;height:5px;border-radius:3px;background:rgba(255,255,255,.7);margin:0 auto}
    .actt-desmos-head{cursor:ns-resize;touch-action:none;flex-wrap:wrap;row-gap:4px}
    .actt-desmos-head .actt-desmos-gripwrap{flex:1 1 100%;padding:2px 0 0}
    /* The reference sheet as a sheet on a phone, the nav still reachable. */
    .actt-refpanel{top:auto;right:0;left:0;bottom:var(--actt-foot-h,60px);width:auto;max-height:55dvh;border-radius:14px 14px 0 0}
    .actt-refhead{cursor:default}
    .actt-card{order:1;border-radius:0;max-width:none}
    .actt-foot{padding:10px 12px;gap:6px}
    /* The save line gets its own row on a phone rather than truncating. */
    .actt-progrow{flex-wrap:wrap;row-gap:2px}
    .actt-save{order:3;flex:1 1 100%;text-align:left;min-height:0}
    .actt-save:empty{display:none}
    .actt-foot .actt-btn{padding:9px 12px;font-size:13px}
    .actt-foot-spacer{display:none}
    /* Room for the header's tools: the exam name alone on a phone. */
    .actt-title-long{display:none}
    /* A figure must not push the answer choices below the fold: on a phone
       only two of four choices were visible on figure items, and the correct
       one needed a scroll to exist (owner report, 2026-09-09). Cap the figure
       — preserveAspectRatio keeps it undistorted — and tighten the spacing. */
    .actt-fig{margin:0 0 8px}
    .actt-fig svg{max-height:min(26vh,160px);width:auto;max-width:100%;padding:6px}
    .actt-q{font-size:15.5px;margin:2px 0 10px}
    .actt-opts{gap:6px}
    .actt-opts--grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
    .actt-opt{padding:9px 12px;font-size:14.5px}
    .actt-body{padding:12px 14px}
  }`;

  // Everything that differs between the exams this runner delivers. The
  // server's twin is utils/practiceTests.js; the runner only needs what it
  // shows. One runner, so a fix to navigation, saving or the answer sheet
  // reaches every exam at once.
  const EXAMS = {
    act: {
      key: 'act',
      name: 'ACT',
      article: 'an',
      apiBase: '/api/act-test',
      guestApiBase: '/api/act-practice',
      guestKey: 'mathmatix.actGuestTest',            // public/js/act-handoff.js reads this
      guestHistoryKey: 'mathmatix.actGuestHistory',
      minutes: 50,
      items: 45,
      choices: 'four answer choices',
      scale: '1–36',
      // Real-ACT letter alternation: even question numbers show F–G–H–J.
      evenLetters: { A: 'F', B: 'G', C: 'H', D: 'J', E: 'K' },
      referenceSheet: false,
      calculator: 'scientific',      // the shared mmCalculator
      courseId: 'act-prep',
      seedHint: 'npm run act:seed',
      categoryLabels: {
        'integrating-essential-skills': 'Essential skills',
        'number-quantity': 'Number & quantity',
        'algebra': 'Algebra',
        'functions': 'Functions',
        'geometry': 'Geometry',
        'statistics-probability': 'Statistics & probability',
        'unknown': 'Other',
      },
    },
    sat: {
      key: 'sat',
      name: 'SAT',
      article: 'an',
      modular: true,                  // two adaptive modules (the intro says so)
      apiBase: '/api/sat-test',
      guestApiBase: '/api/sat-practice',             // the public test at /sat
      guestKey: 'mathmatix.satGuestTest',            // public/js/act-handoff.js reads this
      guestHistoryKey: 'mathmatix.satGuestHistory',
      minutes: 70,
      items: 44,
      choices: 'multiple choice plus questions where you type your own answer',
      scale: '200–800',
      evenLetters: null,              // the SAT letters every question A–D
      referenceSheet: true,
      // The digital SAT has Desmos built in, so the practice test does too.
      // Falls back to the scientific calculator if Desmos cannot load.
      calculator: 'desmos',
      courseId: 'sat-prep',
      seedHint: 'npm run seed:all -- --only=sat-items',
      categoryLabels: {
        'algebra': 'Algebra',
        'advanced-math': 'Advanced math',
        'problem-solving-data': 'Problem-solving & data',
        'geometry-trig': 'Geometry & trig',
        'unknown': 'Other',
      },
    },
    // The junior tests. Each is its senior exam's runner with its own rail,
    // scale and storage keys; each feeds that exam's prep course.
    psat: {
      key: 'psat',
      name: 'PSAT',
      article: 'a',
      modular: true,
      apiBase: '/api/psat-test',
      guestApiBase: '/api/psat-practice',            // the public test at /psat
      guestKey: 'mathmatix.psatGuestTest',           // public/js/act-handoff.js reads this
      guestHistoryKey: 'mathmatix.psatGuestHistory',
      minutes: 70,
      items: 44,
      choices: 'multiple choice plus questions where you type your own answer',
      scale: '160–760',
      evenLetters: null,
      referenceSheet: true,
      calculator: 'desmos',           // built into the digital PSAT, as on the SAT
      courseId: 'sat-prep',
      seedHint: 'npm run seed:all -- --only=sat-items',
      categoryLabels: {
        'algebra': 'Algebra',
        'advanced-math': 'Advanced math',
        'problem-solving-data': 'Problem-solving & data',
        'geometry-trig': 'Geometry & trig',
        'unknown': 'Other',
      },
    },
    preact: {
      key: 'preact',
      name: 'PreACT',
      article: 'a',
      apiBase: '/api/preact-test',
      guestApiBase: '/api/preact-practice',
      guestKey: 'mathmatix.preactGuestTest',         // public/js/act-handoff.js reads this
      guestHistoryKey: 'mathmatix.preactGuestHistory',
      minutes: 45,
      items: 36,
      choices: 'four answer choices',
      scale: '1–35',
      evenLetters: null,              // A–D throughout; F–J is the ACT's
      referenceSheet: false,
      calculator: 'scientific',
      courseId: 'act-prep',
      seedHint: 'npm run act:seed',
      categoryLabels: {
        'integrating-essential-skills': 'Essential skills',
        'number-quantity': 'Number & quantity',
        'algebra': 'Algebra',
        'functions': 'Functions',
        'geometry': 'Geometry',
        'statistics-probability': 'Statistics & probability',
        'unknown': 'Other',
      },
    },
  };

  function api(url, opts) {
    const fetcher = window.csrfFetch || window.fetch;
    return fetcher(url, opts).then(r => r.json());
  }

  // The same call, keeping the HTTP status: { ok, status, body }. Never
  // rejects — a network failure is status 0 — so a caller can tell "the
  // server said 429, retry in N seconds" from "here is your question" and
  // never shows an error body as if it were content.
  function apiRaw(url, opts) {
    const fetcher = window.csrfFetch || window.fetch;
    return Promise.resolve()
      .then(() => fetcher(url, opts))
      .then((r) => r.json().catch(() => null).then((body) => ({ ok: r.ok, status: r.status, body })))
      .catch(() => ({ ok: false, status: 0, body: null }));
  }

  // Where a guest test's id + bearer token live between page loads: resume a
  // test after a refresh, and claim a finished one after signup.
  // Per exam: an ACT and an SAT guest test in one browser never touch each other.
  function readGuest(exam) {
    try { const raw = localStorage.getItem(exam.guestKey); return raw ? JSON.parse(raw) : null; } catch (_) { return null; }
  }
  function writeGuest(exam, v) {
    try { if (v) localStorage.setItem(exam.guestKey, JSON.stringify(v)); else localStorage.removeItem(exam.guestKey); } catch (_) { /* storage off: no resume/claim */ }
  }
  // The signed-in runner's test in progress (just its id — the server checks
  // the account), so reopening the runner can offer "Resume test (N answered,
  // mm:ss left)" instead of the full intro. Guests keep theirs in guestKey.
  function activeKey(exam) { return `mathmatix.${exam.key}ActiveTest`; }
  function readActive(exam) {
    try { const raw = localStorage.getItem(activeKey(exam)); return raw ? JSON.parse(raw) : null; } catch (_) { return null; }
  }
  function writeActive(exam, v) {
    try { if (v) localStorage.setItem(activeKey(exam), JSON.stringify(v)); else localStorage.removeItem(activeKey(exam)); } catch (_) { /* storage off */ }
  }
  function fmtClock(secs) {
    const t = Math.max(0, Math.round(Number(secs) || 0));
    return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  }
  // Touch screen? (The Desmos keypad is for these; a keyboard doesn't need it.)
  function isTouchDevice() {
    try {
      if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) return true;
      return Number(navigator.maxTouchPoints) > 0 && !(window.matchMedia && window.matchMedia('(pointer: fine)').matches);
    } catch (_) { return false; }
  }

  // Earlier guest tests in this browser (id + token, newest first). Sent with
  // /start so a retake never repeats their questions.
  function readGuestHistory(exam) {
    try { const v = JSON.parse(localStorage.getItem(exam.guestHistoryKey) || '[]'); return Array.isArray(v) ? v : []; } catch (_) { return []; }
  }
  function rememberGuestTest(exam, rec) {
    if (!rec || !rec.sessionId || !rec.token) return;
    try {
      const list = readGuestHistory(exam).filter((e) => e && e.sessionId !== rec.sessionId);
      list.unshift({ sessionId: rec.sessionId, token: rec.token });
      localStorage.setItem(exam.guestHistoryKey, JSON.stringify(list.slice(0, 5)));
    } catch (_) { /* best effort */ }
  }

  class ActTest {
    constructor(opts) {
      opts = opts || {};
      this.exam = EXAMS[opts.exam] || EXAMS.act;
      // Only the ACT has a public guest rail.
      this.guest = !!opts.guest && !!this.exam.guestApiBase;
      this.apiBase = this.guest ? this.exam.guestApiBase : this.exam.apiBase;
      this.catLabel = (k) => this.exam.categoryLabels[k] || k;
      this.sessionId = null;
      this.current = null;
      this.selected = null;
      this.total = 60;
      this.pos = 1;                 // 1-based position of the question on screen
      this.state = new Map();       // position → {answer, flagged} (mirror of server)
      this.itemStart = 0;
      this.deadline = 0;
      this.timerId = null;
      this._navSeq = 0;             // bumps on every navigation; stale /problem replies are dropped
      this._navPos = null;          // the question being loaded, while one is
      this.saves = createSaveQueue({
        send: (entry) => this._apiRaw('/save-answer', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: entry.sessionId,
            problemId: entry.problemId,
            position: entry.position,
            answer: entry.answer,
            flagged: entry.flagged,
            seq: entry.seq,
            responseTime: entry.responseTime,
          }),
        }),
        onStatus: (st) => this._renderSaveStatus(st),
        onTerminal: (entry, body) => {
          if (body && body.timeUp && entry.sessionId === this.sessionId) this._timeUp();
        },
      });
      this._injectCss();
    }

    // Every runner call goes through here: the right rail, plus the guest's
    // bearer token on the guest rail. (/history is signed-in only and keeps
    // calling api() directly.)
    _api(path, opts) {
      return api(this.apiBase + path, this._withGuest(opts));
    }
    _apiRaw(path, opts) {
      return apiRaw(this.apiBase + path, this._withGuest(opts));
    }
    _withGuest(opts) {
      opts = Object.assign({}, opts || {});
      if (this.guest) {
        const g = readGuest(this.exam);
        opts.headers = Object.assign({}, opts.headers || {}, g && g.token ? { 'X-Act-Guest-Token': g.token } : {});
      }
      return opts;
    }

    /**
     * POST that survives a busy server: a 429 waits the server's retryAfter,
     * a network error or 5xx backs off, up to `attempts` tries. `onWait(ms)`
     * lets the screen say what is happening. Resolves { ok, status, body }.
     */
    async _postWithRetry(path, payload, onWait, attempts) {
      const max = attempts || 6;
      let res = null;
      for (let i = 0; i < max; i++) {
        res = await this._apiRaw(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        const busy = res.status === 429 || res.status === 0 || res.status >= 500;
        if (!busy || i === max - 1) return res;
        const waitMs = res.status === 429 ? retryAfterMs(res, 60000) : Math.min(16000, 1000 * Math.pow(2, i));
        if (onWait) onWait(waitMs);
        await new Promise((r) => setTimeout(r, waitMs));
      }
      return res;
    }

    // ── Modules (the SAT's two adaptive halves) ──────────────────
    // A modular test reports `module` = { current, count, first, last }.
    // Only the current module's positions are reachable, and question numbers
    // restart at 1 in each module, as in Bluebook. Without `module` (the ACT)
    // these collapse to the whole form, positions 1..total.
    _first() { return this.mod ? this.mod.first : 1; }
    _last() { return this.mod ? this.mod.last : this.total; }
    _count() { return this._last() - this._first() + 1; }
    _num(pos) { return pos - this._first() + 1; }
    _moreModules() { return !!(this.mod && this.mod.current < this.mod.count); }
    // Time ran out (or the server says it did): the next module, or the end.
    _timeUp() { if (this._moreModules()) this.nextModule(true); else this.complete(); }

    _injectCss() {
      if (document.getElementById('actt-style')) return;
      const s = document.createElement('style');
      s.id = 'actt-style';
      s.textContent = CSS;
      document.head.appendChild(s);
    }

    _mount() {
      if (this.overlay) return;
      this.overlay = document.createElement('div');
      this.overlay.className = 'actt-overlay';
      this.overlay.innerHTML = `
        <div class="actt-card" role="dialog" aria-modal="true" aria-label="${this.exam.name} Math Practice Test">
          <div class="actt-head">
            <span class="actt-title">📐 ${this.exam.name}<span class="actt-title-long">&nbsp;Math Practice Test</span></span>
            <span style="display:flex;align-items:center;gap:10px">
              ${this.exam.referenceSheet ? `<button class="actt-x actt-hbtn" id="actt-ref" aria-label="Reference sheet" aria-expanded="false" aria-controls="actt-refpanel" title="Formulas the ${this.exam.name} gives you" style="display:none">Reference</button>` : ''}
              <button class="actt-x actt-hbtn" id="actt-calc" aria-label="Calculator" title="Calculator (allowed on the ${this.exam.name})" style="display:none">Calc</button>
              <span class="actt-timer" id="actt-timer" role="timer" aria-label="Time remaining"></span>
              <button class="actt-x" id="actt-close" aria-label="Close">×</button>
            </span>
          </div>
          <div class="actt-progwrap" id="actt-progwrap" style="display:none">
            <div class="actt-progrow"><span id="actt-qnum"></span><span class="actt-save" id="actt-save" role="status" aria-live="polite"></span><span id="actt-qpct"></span></div>
            <div class="actt-bar"><div class="actt-fill" id="actt-fill"></div></div>
          </div>
          <div class="actt-pal" id="actt-pal" role="group" aria-label="Questions"></div>
          <div class="actt-timewarn" id="actt-timewarn" role="alert" hidden><span id="actt-timewarn-text"></span><button type="button" id="actt-timewarn-x" aria-label="Dismiss time warning">×</button></div>
          ${this.exam.referenceSheet ? `<div class="actt-refpanel" id="actt-refpanel" role="dialog" aria-label="Reference sheet" hidden><div class="actt-refhead" id="actt-refhead"><span>Reference sheet</span><button type="button" class="actt-refx" id="actt-refx" aria-label="Close reference sheet">×</button></div><div class="actt-refbody">${REFERENCE_SHEET_HTML}</div></div>` : ''}
          <div class="actt-body" id="actt-body"></div>
          <div class="actt-foot" id="actt-foot" style="display:none">
            <button class="actt-btn actt-skip" id="actt-back">◀ Back</button>
            <button class="actt-btn actt-skip actt-flagbtn" id="actt-flag" aria-pressed="false" title="Flag this question to come back to it">🚩 Flag</button>
            <span class="actt-foot-spacer" style="flex:1"></span>
            <button class="actt-btn actt-skip" id="actt-map" aria-expanded="false" aria-controls="actt-pal" title="Jump to any question">Questions</button>
            <button class="actt-btn actt-next" id="actt-next">Next ▶</button>
          </div>
        </div>
        `;
      document.body.appendChild(this.overlay);
      this.overlay.querySelector('#actt-close').addEventListener('click', () => this._requestClose());
      this.overlay.querySelector('#actt-timewarn-x').addEventListener('click', () => { this.el('actt-timewarn').hidden = true; });
      this.overlay.querySelector('#actt-back').addEventListener('click', () => this.goTo(this._here() - 1));
      this.overlay.querySelector('#actt-flag').addEventListener('click', () => this.toggleFlag());
      this.overlay.querySelector('#actt-map').addEventListener('click', () => {
        const open = this.el('actt-pal').classList.toggle('open');
        this.el('actt-map').setAttribute('aria-expanded', String(open));
      });
      this.overlay.querySelector('#actt-next').addEventListener('click', () => {
        if (this._navPos != null) { this.goTo(this._navPos + 1); return; }
        if (this.pos >= this._last()) this.showReview(); else this.goTo(this.pos + 1);
      });
      this.overlay.querySelector('#actt-calc').addEventListener('click', () => this._toggleCalc());
      this.el = (id) => this.overlay.querySelector('#' + id);
      if (this.exam.referenceSheet) {
        this.el('actt-ref').addEventListener('click', () => this._toggleRef());
        this.el('actt-refx').addEventListener('click', () => this._hideRef());
        this._wireRefDrag();
      }

      // The calculator is the shared component (js/mmCalculator.js) — the same
      // one chat and /calculator.html use. It used to be built inline here,
      // markup, keypad, evaluator and CSS, and that copy is what the other two
      // surfaces were consolidated ONTO; this is now just another host.
      // Mounted as a sibling of the card inside the centred overlay so it docks
      // beside it with no fixed-position clipping.
      this.calc = window.MMCalculator.create({ variant: 'dock' });
      this.calc.mount(this.overlay);
    }

    // The ACT permits a calculator on EVERY Math question, so the baseline
    // offers one or it understates the score and mis-targets the whole
    // bootcamp. It is ALWAYS available here regardless of the teacher/IEP
    // tutoring-time restriction, because that restriction is a practice
    // choice, not a test condition. Dismissed on close()/complete() so it
    // never strands over the results screen.
    _toggleCalc() {
      if (this.exam.calculator === 'desmos' && !this._desmosFailed) return this._toggleDesmos();
      if (this.calc) this.calc.toggle();
    }
    _hideCalc() { if (this.calc) this.calc.hide(); this._hideDesmos(); this._hideRef(); }

    // ── Desmos (SAT) ──────────────────────────────────────────────
    // Loaded on the first tap — the script is ~4 MB — through
    // /vendor/desmos-calculator.js, which attaches our API key server-side
    // (utils/desmos.js). One calculator per runner, so graphs and expressions
    // survive moving between questions, as in Bluebook; a fresh test clears it.
    _loadDesmos() {
      if (window.Desmos && window.Desmos.GraphingCalculator) return Promise.resolve(window.Desmos);
      if (!ActTest._desmosLoad) {
        ActTest._desmosLoad = new Promise((resolve, reject) => {
          const sc = document.createElement('script');
          sc.src = '/vendor/desmos-calculator.js';
          sc.async = true;
          sc.onload = () => (window.Desmos && window.Desmos.GraphingCalculator ? resolve(window.Desmos) : reject(new Error('Desmos missing')));
          sc.onerror = () => reject(new Error('Desmos unavailable'));
          document.head.appendChild(sc);
        }).catch((e) => { ActTest._desmosLoad = null; throw e; });
      }
      return ActTest._desmosLoad;
    }

    _mountDesmosPanel() {
      if (this._desmosPanel) return this._desmosPanel;
      const panel = document.createElement('div');
      panel.className = 'actt-desmos';
      panel.setAttribute('role', 'region');
      panel.setAttribute('aria-label', 'Graphing calculator');
      panel.innerHTML = '<div class="actt-desmos-head"><span class="actt-desmos-gripwrap" aria-hidden="true"><span class="actt-desmos-grip"></span></span><span>Graphing calculator</span>'
        + '<button type="button" class="actt-desmos-x" aria-label="Close calculator">×</button></div>'
        + '<div class="actt-desmos-body"><div class="actt-center">Loading the calculator…</div></div>';
      panel.querySelector('.actt-desmos-x').addEventListener('click', () => this._hideDesmos());
      this.overlay.appendChild(panel);
      this._desmosPanel = panel;
      this._wireSheetResize(panel.querySelector('.actt-desmos-head'));
      return panel;
    }

    // Phones: the Desmos sheet (and the reference sheet) sit on top of the
    // nav bar, never over it. Measure the bar; keep the sheet's height inside
    // what is left.
    _isPhone() { return !!(window.matchMedia && window.matchMedia('(max-width:700px)').matches); }
    _layoutDesmosSheet(heightPx) {
      if (!this.overlay) return;
      const foot = this.el('actt-foot');
      const footH = foot && foot.offsetParent !== null ? foot.offsetHeight : 0;
      this.overlay.style.setProperty('--actt-foot-h', `${footH}px`);
      const vh = window.innerHeight || 800;
      const min = Math.round(vh * 0.25);
      const max = Math.max(min, vh - footH - 120);   // the question's top stays visible
      const h = heightPx != null ? heightPx : (this._sheetH || Math.round(vh * 0.45));
      this._sheetH = Math.min(max, Math.max(min, h));
      this.overlay.style.setProperty('--actt-sheet-h', `${this._sheetH}px`);
      if (this._desmosCalc) this._desmosCalc.resize();
    }
    // Drag the sheet's header up or down to resize it (phones only).
    _wireSheetResize(handle) {
      if (!handle) return;
      handle.addEventListener('pointerdown', (e) => {
        if (!this._isPhone() || e.target.closest('button')) return;
        const startY = e.clientY;
        const startH = this._sheetH || Math.round((window.innerHeight || 800) * 0.45);
        handle.setPointerCapture && handle.setPointerCapture(e.pointerId);
        const move = (ev) => this._layoutDesmosSheet(startH + (startY - ev.clientY));
        const up = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up); };
        handle.addEventListener('pointermove', move);
        handle.addEventListener('pointerup', up);
        handle.addEventListener('pointercancel', up);
      });
    }

    async _toggleDesmos() {
      const panel = this._mountDesmosPanel();
      if (panel.classList.contains('open')) return this._hideDesmos();
      panel.classList.add('open');
      this.overlay.classList.add('actt-desmos-on');
      if (this._isPhone()) this._layoutDesmosSheet();
      if (this._desmosCalc) { this._desmosCalc.resize(); return; }
      try {
        const Desmos = await this._loadDesmos();
        const body = panel.querySelector('.actt-desmos-body');
        body.innerHTML = '';
        this._desmosCalc = Desmos.GraphingCalculator(body, {
          // The on-screen keypad is for touch screens; with a keyboard it
          // only takes room from the graph.
          keypad: isTouchDevice(), expressions: true, settingsMenu: false, zoomButtons: true,
          border: false, links: false, pasteGraphLink: false, images: false,
          folders: false, notes: false, sliders: true, expressionsCollapsed: false,
        });
      } catch {
        // No key, offline, or blocked: the scientific calculator still works.
        this._desmosFailed = true;
        this._hideDesmos();
        if (this.calc) this.calc.show();
      }
    }

    _hideDesmos() {
      if (!this._desmosPanel) return;
      this._desmosPanel.classList.remove('open');
      if (this.overlay) this.overlay.classList.remove('actt-desmos-on');
    }

    // The SAT prints a formula sheet with every test; Bluebook keeps it one
    // tap away. It floats over the test — it used to open inline above the
    // question and push the choices off screen — and can be dragged aside.
    _toggleRef() {
      const panel = this.el('actt-refpanel');
      if (!panel) return;
      panel.hidden = !panel.hidden;
      this.el('actt-ref').setAttribute('aria-expanded', String(!panel.hidden));
      if (!panel.hidden && this._isPhone()) this._layoutDesmosSheet();
    }
    _wireRefDrag() {
      const panel = this.el('actt-refpanel');
      const head = this.el('actt-refhead');
      if (!panel || !head) return;
      head.addEventListener('pointerdown', (e) => {
        if (this._isPhone() || e.target.closest('button')) return;
        const r = panel.getBoundingClientRect();
        const dx = e.clientX - r.left;
        const dy = e.clientY - r.top;
        head.setPointerCapture && head.setPointerCapture(e.pointerId);
        const move = (ev) => {
          const x = Math.min(Math.max(0, ev.clientX - dx), window.innerWidth - 80);
          const y = Math.min(Math.max(0, ev.clientY - dy), window.innerHeight - 60);
          panel.style.left = `${x}px`; panel.style.top = `${y}px`; panel.style.right = 'auto';
        };
        const up = () => { head.removeEventListener('pointermove', move); head.removeEventListener('pointerup', up); head.removeEventListener('pointercancel', up); };
        head.addEventListener('pointermove', move);
        head.addEventListener('pointerup', up);
        head.addEventListener('pointercancel', up);
      });
    }
    _hideRef() {
      const panel = this.el && this.el('actt-refpanel');
      if (panel && !panel.hidden) this._toggleRef();
    }
    _showTestTools(on) {
      this.el('actt-calc').style.display = on ? '' : 'none';
      const ref = this.el('actt-ref');
      if (ref) ref.style.display = on ? '' : 'none';
      if (!on) this._hideRef();
    }

    // Intro / "Begin" screen. The timer starts only when the student clicks
    // Begin — never on open() — so a baseline can be presented (or auto-opened as
    // the course's registration step) without ambushing them into a running clock.
    // No pause by design: pacing is part of what the ACT measures, so a pausable
    // baseline would post an inflated score and mis-target the whole bootcamp.
    async open() {
      this._mount();
      this._show();
      this._clearTimer();                               // no clock on the intro
      this._offerResume();                              // async: relabels Begin when a test is waiting
      this._showTestTools(false);                      // calc + reference appear with the test
      this.el('actt-foot').style.display = 'none';
      const N = this.exam.name;
      if (this.exam.modular) {
        this.el('actt-body').innerHTML = `
        <div style="max-width:540px;margin:0 auto;padding:6px 4px 4px">
          <h2 style="margin:0 0 10px;font-size:20px">${this.guest ? `Free ${N} Math practice test` : `${N} Math practice test`}</h2>
          <p style="margin:0 0 14px;line-height:1.5">A full, timed ${N} Math section: <strong>two modules of 22 questions, 35 minutes each</strong>, calculator and reference sheet allowed throughout. Like the real ${N}, how you do on Module 1 decides whether Module 2 is harder or easier. You get an estimated ${this.exam.scale} score the moment you finish${this.guest ? '.' : ', and every question you miss is waiting for you and your tutor afterward.'}</p>
          <ul style="margin:0 0 18px;padding-left:20px;line-height:1.6">
            <li>Most questions are multiple choice. About a quarter ask you to <strong>type your own answer</strong> — the box shows a preview and the rules for what it accepts.</li>
            <li><strong>It's timed and can't be paused.</strong> Pacing is part of the score. Find a quiet spot and grab scratch paper first.</li>
            <li><strong>Move freely</strong> — go back, change answers, and 🚩 flag anything you want to revisit.</li>
            <li>There's no penalty for guessing, so answer everything before time runs out.</li>
          </ul>
          <button id="actt-begin" style="width:100%;padding:13px 16px;font-size:16px;font-weight:700;border:0;border-radius:12px;cursor:pointer;color:#fff;background:linear-gradient(135deg,#6366f1,#8b5cf6)">${this.guest ? 'Start the test' : 'Begin when ready'}</button>
        </div>`;
        const sb = this.overlay.querySelector('#actt-begin');
        if (sb) sb.addEventListener('click', () => this._begin());
        return;
      }
      if (this.guest) {
        this.el('actt-body').innerHTML = `
        <div style="max-width:520px;margin:0 auto;padding:6px 4px 4px">
          <h2 style="margin:0 0 10px;font-size:20px">Free ${N} Math practice test</h2>
          <p style="margin:0 0 14px;line-height:1.5">A full, timed ${N} Math section: <strong>${this.exam.items} questions, ${this.exam.minutes} minutes</strong>, four answer choices, calculator allowed. You get an estimated ${this.exam.scale} score the moment you finish.</p>
          <ul style="margin:0 0 18px;padding-left:20px;line-height:1.6">
            <li><strong>It's timed and can't be paused</strong> — just like the real ${N}. Pacing is part of the score.</li>
            <li>Do it in <strong>one sitting</strong>. Find a quiet spot and grab scratch paper first.</li>
            <li><strong>Move freely</strong> — go back, change answers, and 🚩 flag anything you want to revisit.</li>
            <li>Unanswered questions count as wrong, so guess before time runs out.</li>
          </ul>
          <button id="actt-begin" style="width:100%;padding:13px 16px;font-size:16px;font-weight:700;border:0;border-radius:12px;cursor:pointer;color:#fff;background:linear-gradient(135deg,#6366f1,#8b5cf6)">Start the test</button>
        </div>`;
        const gb = this.overlay.querySelector('#actt-begin');
        if (gb) gb.addEventListener('click', () => this._begin());
        return;
      }
      this.el('actt-body').innerHTML = `
        <div style="max-width:520px;margin:0 auto;padding:6px 4px 4px">
          <h2 style="margin:0 0 10px;font-size:20px">Your baseline ${N} Math test</h2>
          <p style="margin:0 0 14px;line-height:1.5">This is your <strong>baseline</strong> — a full, timed ${N} Math section (${this.exam.items} questions, ${this.exam.minutes} minutes). Your tutor uses the results to focus your prep on exactly what you need, and marks anything you ace as done so you don't re-grind it.</p>
          <ul style="margin:0 0 18px;padding-left:20px;line-height:1.6">
            <li><strong>It's timed and can't be paused</strong> — just like the real ${N}. Pacing is part of the score.</li>
            <li>Do it in <strong>one sitting</strong>. Find a quiet spot and grab scratch paper first.</li>
            <li><strong>Move freely</strong> — go back, change answers, and 🚩 flag anything you want to revisit, just like the real ${N}. Nothing is locked in until time's up.</li>
            <li>Don't stress any single question — answer (or flag it), move on, keep the clock moving.</li>
          </ul>
          <button id="actt-begin" style="width:100%;padding:13px 16px;font-size:16px;font-weight:700;border:0;border-radius:12px;cursor:pointer;color:#fff;background:linear-gradient(135deg,#6366f1,#8b5cf6)">Begin when ready</button>
        </div>`;
      const beginBtn = this.overlay.querySelector('#actt-begin');
      if (beginBtn) beginBtn.addEventListener('click', () => this._begin());
    }

    // A test is waiting in this browser (closed mid-test, or the page was
    // reloaded): say so, with how far along it is and how long is left, and
    // make Begin a Resume. It used to show "Start the free test" and the
    // whole intro, as if nothing had happened (QA, 2026-10-13).
    async _offerResume() {
      const rec = this.guest ? readGuest(this.exam) : readActive(this.exam);
      const sid = rec && rec.sessionId && (!this.guest || rec.status === 'in_progress') ? rec.sessionId : null;
      if (!sid) return;
      const res = await this._apiRaw(`/overview?sessionId=${encodeURIComponent(sid)}`);
      const ov = res && res.ok ? res.body : null;
      if (!ov || ov.status !== 'in_progress' || !(ov.remainingSeconds > 0)) {
        if (!this.guest && res && (res.status === 404 || res.status === 403 || (ov && ov.status && ov.status !== 'in_progress'))) writeActive(this.exam, null);
        return;
      }
      const btn = this.el('actt-begin');
      if (!btn || !btn.isConnected) return;
      const answered = (ov.items || []).filter((it) => it.answered).length;
      const mod = ov.module && ov.module.count > 1 ? ` · Module ${ov.module.current}` : '';
      btn.textContent = `Resume test (${answered} answered, ${fmtClock(ov.remainingSeconds)} left)`;
      if (!btn.parentNode.querySelector('.actt-resume-note')) {
        const note = document.createElement('p');
        note.className = 'actt-resume-note';
        note.textContent = `You have a test in progress${mod}. The clock kept running while you were away, just like the real ${this.exam.name}.`;
        btn.parentNode.insertBefore(note, btn);
      }
    }

    // The ×: mid-test, ask first — closing does not pause the clock.
    _requestClose() {
      if (!this._running) return this.close();
      if (this._confirmLayer) return;
      const answered = this._answeredCount();
      const layer = document.createElement('div');
      layer.className = 'actt-confirm';
      layer.innerHTML = `<div class="actt-confirm-card" role="alertdialog" aria-modal="true" aria-labelledby="actt-confirm-h" aria-describedby="actt-confirm-p">
          <h2 id="actt-confirm-h">Leave the test?</h2>
          <p id="actt-confirm-p">The clock keeps running while you're away — like the real ${this.exam.name}, this test can't be paused. Your ${answered} answer${answered === 1 ? ' is' : 's are'} saved, and you can come back and resume until time runs out.</p>
          <div class="actt-confirm-btns">
            <button type="button" class="actt-btn actt-skip" id="actt-confirm-leave">Leave test</button>
            <button type="button" class="actt-btn actt-next" id="actt-confirm-stay">Keep working</button>
          </div>
        </div>`;
      const done = () => {
        layer.remove();
        this._confirmLayer = null;
        document.removeEventListener('keydown', key, true);
      };
      const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(); } };
      document.addEventListener('keydown', key, true);
      this.overlay.appendChild(layer);
      this._confirmLayer = layer;
      layer.querySelector('#actt-confirm-stay').addEventListener('click', done);
      layer.querySelector('#actt-confirm-leave').addEventListener('click', () => {
        done();
        this._flushGridIn();
        this.saves.flush({ timeoutMs: 3000 });   // best effort; the server has the rest
        this.close();
      });
      layer.querySelector('#actt-confirm-stay').focus();
    }

    // A test is under way: the × asks first, and leaving the page warns.
    _setRunning(on) {
      this._running = !!on;
      if (on && !this._unloadGuard) {
        this._unloadGuard = (e) => { if (this._running) { e.preventDefault(); e.returnValue = ''; } };
        window.addEventListener('beforeunload', this._unloadGuard);
      } else if (!on && this._unloadGuard) {
        window.removeEventListener('beforeunload', this._unloadGuard);
        this._unloadGuard = null;
      }
    }

    // No clock on screen until a test's own deadline is known. The header
    // used to show the PREVIOUS test's remaining time under "Building your
    // practice test…" (QA, 2026-10-13).
    _clearTimer() {
      this._stopTimer();
      const t = this.el('actt-timer');
      if (t) { t.textContent = ''; t.classList.remove('low'); t.style.display = 'none'; }
      const w = this.el('actt-timewarn');
      if (w) w.hidden = true;
    }

    // Actually start (or resume) the test + the clock. Only reached via the
    // Begin button, so the timer never starts behind the student's back.
    async _begin() {
      this._clearTimer();
      this._showTestTools(true);
      this.el('actt-body').innerHTML = '<div class="actt-center">Building your practice test…</div>';
      try {
        // A guest resumes the test this browser already has in progress (the
        // server checks the token); otherwise the server mints a new one.
        const prior = this.guest ? readGuest(this.exam) : null;
        const startBody = (prior && prior.status === 'in_progress' && prior.sessionId) ? { sessionId: prior.sessionId } : {};
        if (this.guest) {
          // Any test this browser took before, finished or not, is history:
          // its questions are kept out of the next one.
          if (prior && prior.sessionId) rememberGuestTest(this.exam, prior);
          startBody.previous = readGuestHistory(this.exam);
        }
        const data = await this._api('/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(startBody) });
        if (data && data.needsGeneration !== undefined) {
          this.el('actt-body').innerHTML = this.guest
            ? `<div class="actt-err">${escapeHtml(data.message || 'The practice test is not available right now.')}</div>`
            : `<div class="actt-err">The ${this.exam.name} item bank isn't loaded yet.<br><small>Ask an admin to run <code>${this.exam.seedHint}</code>.</small></div>`;
          return;
        }
        if (!data || !data.sessionId) throw new Error((data && data.message) || 'Could not start.');
        if (String(data.sessionId) !== String(this.sessionId)) this.saves.reset();
        this.sessionId = data.sessionId;
        // A new test starts with a blank calculator; a resumed one keeps it.
        if (!data.resumed && this._desmosCalc) this._desmosCalc.setBlank();
        if (this.guest && data.guestToken) {
          writeGuest(this.exam, { sessionId: String(data.sessionId), token: data.guestToken, status: 'in_progress' });
        }
        if (!this.guest) writeActive(this.exam, { sessionId: String(data.sessionId) });
        this.total = data.totalItems || this.exam.items;
        this.mod = data.module || null;
        this.state = new Map();

        // On a resume, rebuild the palette state and land on the first
        // unanswered question rather than question 1.
        let startPos = this._first();
        if (data.resumed) {
          const ov = await this._api(`/overview?sessionId=${encodeURIComponent(this.sessionId)}`);
          (ov && ov.items || []).forEach((it) => {
            if (it.answered || it.flagged) this.state.set(it.position, { answered: !!it.answered, flagged: !!it.flagged });
          });
          const firstUnanswered = (ov && ov.items || []).find((it) => !it.answered);
          startPos = firstUnanswered ? firstUnanswered.position : this._first();
          if (ov && ov.remainingSeconds != null) data.remainingSeconds = ov.remainingSeconds;
        }

        // The server anchors the clock to startedAt — resuming never restarts
        // the hour. (Fallback covers an old server during a deploy window.)
        const remainSecs = (data.remainingSeconds != null)
          ? data.remainingSeconds
          : (data.timeLimitMinutes || this.exam.minutes) * 60;
        this._buildPalette();
        if (data.resumed && remainSecs <= 0) return this._timeUp();
        // The deadline is the server's (startedAt + limit); the display starts
        // once the first question is on screen, so the student never watches
        // a clock tick over a loading message.
        this.deadline = Date.now() + remainSecs * 1000;
        this.el('actt-progwrap').style.display = '';
        this.el('actt-foot').style.display = 'flex';
        this._setRunning(true);
        await this.goTo(startPos);
        this._startTimer();
      } catch (e) {
        this.el('actt-body').innerHTML = `<div class="actt-err">${e.message || 'Something went wrong.'}</div>`;
      }
    }

    // Open the overlay and take the page behind it out of reach: `inert` keeps
    // keyboard focus and screen readers inside the test, which aria-modal
    // alone does not do in every browser.
    _show() {
      this.overlay.style.display = 'flex';
      this._inerted = [];
      Array.prototype.forEach.call(document.body.children, (el) => {
        if (el !== this.overlay && !el.inert && el.tagName !== 'SCRIPT') {
          el.inert = true;
          this._inerted.push(el);
        }
      });
      const card = this.overlay.querySelector('.actt-card');
      if (card && !card.contains(document.activeElement)) {
        card.setAttribute('tabindex', '-1');
        card.focus({ preventScroll: true });
      }
    }

    _releaseInert() {
      (this._inerted || []).forEach((el) => { el.inert = false; });
      this._inerted = [];
    }

    close() {
      this._closeFigureZoom();
      this._setRunning(false);
      this._stopTimer();
      this._hideCalc();
      if (this.overlay) this.overlay.style.display = 'none';
      this._releaseInert();
      // If this was a completed baseline, let the course begin teaching now —
      // adapted to the results. Guarded by _completed so cancelling the test
      // (the X, or closing before finishing) never starts the course early.
      if (this._completed && this.exam.courseId && window.courseManager && typeof window.courseManager.onBaselineComplete === 'function') {
        this._completed = false;
        window.courseManager.onBaselineComplete();
      }
    }

    _startTimer() {
      this._stopTimer();
      const tick = () => {
        const remain = Math.max(0, this.deadline - Date.now());
        const m = Math.floor(remain / 60000);
        const s = Math.floor((remain % 60000) / 1000);
        const t = this.el('actt-timer');
        if (t) {
          t.style.display = '';
          t.textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
          t.classList.toggle('low', remain <= 120000);
        }
        // Five minutes left: a banner a screen reader announces, once per
        // clock (each SAT module has its own).
        if (remain > 0 && remain <= 300000 && this._warnedFor !== this.deadline) {
          this._warnedFor = this.deadline;
          this._showTimeWarning(Math.ceil(remain / 60000));
        }
        if (remain <= 0) { this._stopTimer(); this._timeUp(); }
      };
      tick();
      this.timerId = setInterval(tick, 1000);
    }
    _stopTimer() { if (this.timerId) { clearInterval(this.timerId); this.timerId = null; } }

    _showTimeWarning(mins) {
      const w = this.el('actt-timewarn');
      if (!w) return;
      const where = this._moreModules() ? ` in Module ${this.mod.current}` : '';
      const n = Math.min(5, Math.max(1, mins));
      // Set the text AFTER unhiding, so role=alert is announced.
      w.hidden = false;
      this.el('actt-timewarn-text').textContent = `${n} minute${n === 1 ? '' : 's'} left${where}. Answer anything you skipped — a guess can't cost you.`;
      clearTimeout(this._warnTimer);
      this._warnTimer = setTimeout(() => { w.hidden = true; }, 15000);
    }

    _answeredCount() {
      let n = 0;
      this.state.forEach((s, pos) => {
        if (pos >= this._first() && pos <= this._last() && (s.answer != null || s.answered)) n += 1;
      });
      return n;
    }

    // The question the student is on — or headed to, while it loads.
    _here() { return this._navPos != null ? this._navPos : this.pos; }

    // Jump to any question (Back, Next, palette, review screen). Answers save
    // on click, so navigating away never loses work.
    //
    // The label and the content move TOGETHER. "Question N" used to change
    // while question N−1's stem and choices were still on screen, so on a
    // slow network a student could answer the wrong item under the right
    // number (QA on prod, 2026-10-13). Now the old content is hidden and its
    // controls disabled the moment navigation starts, and a reply for a
    // question the student has already moved past is dropped.
    async goTo(pos) {
      this._closeFigureZoom();
      this._flushGridIn();
      clearTimeout(this._retryTimer);
      pos = Math.min(Math.max(this._first(), pos), this._last());
      const req = ++this._navSeq;
      this._navPos = pos;
      this._showLoading(pos);
      const res = await this._apiRaw(`/problem?sessionId=${encodeURIComponent(this.sessionId)}&position=${pos}`);
      if (req !== this._navSeq) return;          // superseded by a newer navigation
      const data = res.body;
      if (!res.ok || !data || !data.problem) {
        this._showLoadFailed(pos, res);
        return;
      }
      this._navPos = null;
      this.el('actt-body').classList.remove('actt-busy');
      this.el('actt-body').removeAttribute('aria-busy');
      this.pos = pos;
      this.current = data.problem;
      // Merge server truth with local state; local wins (it has in-flight edits).
      const remote = data.response || {};
      const local = this.state.get(pos) || {};
      const st = {
        answer: local.answer !== undefined ? local.answer : (remote.answer != null ? remote.answer : null),
        flagged: local.flagged !== undefined ? local.flagged : !!remote.flagged,
        // The change counter MUST survive a revisit. Rebuilding this object
        // without it restarted the count at 1, so the next change on a
        // question already saved at seq 3 was refused as stale — by the save
        // AND by the answer sheet at submit — and the student was graded on
        // the old pick while the screen showed the new one. The server's
        // stored seq covers a reload, where nothing local survives.
        seq: Math.max(Number(local.seq) || 0, Number(remote.seq) || 0),
      };
      this.state.set(pos, st);
      // What the server holds is the dedupe baseline: revisiting a question
      // re-sends nothing. If the screen holds something the server does not
      // (a save that was refused for good), send it again now.
      this.saves.markSaved(pos, { answer: data.response ? data.response.answer : null, flagged: data.response ? data.response.flagged : false });
      if (st.seq > (Number(remote.seq) || 0)) this._saveFor(pos, data.problem.problemId);
      this.selected = st.answer;
      this.itemStart = Date.now();
      // Re-entering from the review screen: restore the test chrome.
      this.el('actt-progwrap').style.display = '';
      this.el('actt-foot').style.display = 'flex';
      this.render();
    }

    // Navigation started: the label says where we are going, the old question
    // is hidden and inert, and a "Loading…" line appears if it takes a beat.
    _showLoading(pos) {
      this.el('actt-qnum').textContent = `${this.mod ? `Module ${this.mod.current} · ` : ''}Question ${this._num(pos)} of ${this._count()}`;
      const body = this.el('actt-body');
      body.classList.add('actt-busy');
      body.setAttribute('aria-busy', 'true');
      body.querySelectorAll('button, input, textarea, select').forEach((c) => { c.disabled = true; });
      const flag = this.el('actt-flag');
      if (flag) flag.disabled = true;
      const old = body.querySelector('.actt-loading');
      if (old) old.remove();
      const note = document.createElement('div');
      note.className = 'actt-loading';
      note.textContent = `Loading question ${this._num(pos)}…`;
      body.insertBefore(note, body.firstChild);
      // Only show the words if the question is slow; a fast load never flashes.
      setTimeout(() => { if (note.isConnected) note.classList.add('show'); }, 250);
    }

    // The question did not load. Never show the server's error text where
    // the question goes — a 429 once printed "Too many requests, please try
    // again shortly." as the stem. Say what happened and retry: on a 429
    // after the server's retryAfter, otherwise on a tap.
    _showLoadFailed(pos, res) {
      const body = this.el('actt-body');
      body.classList.remove('actt-busy');
      body.removeAttribute('aria-busy');
      const n = this._num(pos);
      const busy = res && res.status === 429;
      const waitMs = busy ? retryAfterMs(res, 30000) : 0;
      body.innerHTML = `<div class="actt-retrybox">
          <div>${busy ? `Question ${n} is taking a moment to load.` : `Question ${n} didn't load.`}</div>
          <div style="font-size:13px;color:#888;margin-top:4px">${busy ? `Trying again in ${Math.ceil(waitMs / 1000)} seconds. Your answers are safe.` : 'Check your connection, then try again. Your answers are safe.'}</div>
          <button class="actt-btn actt-next" id="actt-retryq" style="margin-top:14px">Try again now</button>
        </div>`;
      this.el('actt-retryq').addEventListener('click', () => this.goTo(pos));
      if (busy) this._retryTimer = setTimeout(() => { if (this._navPos === pos) this.goTo(pos); }, waitMs);
    }

    // The small "Saving… / Not saved — retrying" line beside the question
    // number. Non-blocking by design: the student keeps working.
    _renderSaveStatus(st) {
      const el = this.el && this.el('actt-save');
      if (!el) return;
      clearTimeout(this._saveFade);
      el.classList.remove('retry', 'done');
      if (st.state === 'retrying') {
        el.classList.add('retry');
        el.textContent = st.pending > 1 ? `${st.pending} not saved — retrying` : 'Not saved — retrying';
      } else if (st.state === 'saving') {
        el.textContent = 'Saving…';
      } else if (el.textContent) {
        el.textContent = 'Saved';
        this._saveFade = setTimeout(() => { el.classList.add('done'); }, 1200);
      }
    }

    render() {
      const p = this.current;
      const answered = this._answeredCount();
      this.el('actt-qnum').textContent = `${this.mod ? `Module ${this.mod.current} · ` : ''}Question ${this._num(this.pos)} of ${this._count()}`;
      this.el('actt-qpct').textContent = `${answered}/${this._count()} answered`;
      this.el('actt-fill').style.width = `${Math.round((answered / this._count()) * 100)}%`;
      // Real-ACT letter alternation: even question numbers show F–G–H–J (no
      // "I"), odd show A–D. Display alias ONLY — data-label / save-answer /
      // grading all stay on the stored positional A–D letters. The SAT has
      // no alternation.
      const evenLab = this.exam.evenLetters;
      const disp = (lab) => (evenLab && this.pos % 2 === 0 ? (evenLab[lab] || lab) : lab);
      if (p.answerType && p.answerType !== 'multiple-choice') return this._renderGridIn(p);
      const opts = (p.options || []).map(o =>
        `<button class="actt-opt${o.label === this.selected ? ' sel' : ''}" data-label="${o.label}" role="radio" aria-checked="${o.label === this.selected}" aria-label="Choice ${disp(o.label)}: ${escapeHtml(o.text)}"><span class="actt-optlab" aria-hidden="true">${disp(o.label)}</span><span>${keepMath(prettyMath(matrixHtml(escapeHtml(o.text))))}</span></button>`
      ).join('');
      // Figure is our own generated SVG (from the item bank), not user input.
      // Guard: only render a bare <svg> with no scripts.
      const fig = (p.svg && /^<svg[\s>]/.test(p.svg) && !/<script/i.test(p.svg))
        ? `<div class="actt-fig">${p.svg}</div>` : '';
      // Short choices (numbers, "18π", "2/15") sit two to a row on a phone, the
      // way a printed ACT lays them out — with a figure above, four stacked
      // rows pushed the last choices below the fold.
      const shortChoices = (p.options || []).length > 0 && (p.options || []).every((o) => String(o.text || '').length <= 12);
      // The figure goes AFTER the stem: items say "in the figure below", and
      // rendering it above contradicted every one of them.
      this.el('actt-body').innerHTML = `<div class="actt-q" id="actt-qtext">${stemHtml(keepMath(prettyMath(matrixHtml(escapeHtml(p.content || '')))))}</div>${fig}<div class="actt-opts${shortChoices ? ' actt-opts--grid' : ''}" role="radiogroup" aria-labelledby="actt-qtext">${opts}</div>`;
      this._labelFigure();
      this.el('actt-body').querySelectorAll('.actt-opt').forEach(btn => {
        btn.addEventListener('click', () => {
          // Tapping the choice that is already picked changes nothing — and
          // sends nothing.
          if (btn.getAttribute('data-label') === this.selected) return;
          this.selected = btn.getAttribute('data-label');
          this.el('actt-body').querySelectorAll('.actt-opt').forEach(b => {
            b.classList.toggle('sel', b === btn);
            b.setAttribute('aria-checked', String(b === btn));
          });
          const st = this.state.get(this.pos) || {};
          st.answer = this.selected;
          // Per-question change counter. Saves are fire-and-forget, so two can
          // be in flight for one question (a mis-tap and its correction); the
          // server keeps whichever carries the HIGHER seq, never whichever
          // request it happened to finish last.
          st.seq = (st.seq || 0) + 1;
          this.state.set(this.pos, st);
          this._save();
          this._syncPalette();
          const n = this._answeredCount();
          this.el('actt-qpct').textContent = `${n}/${this._count()} answered`;
          this.el('actt-fill').style.width = `${Math.round((n / this._count()) * 100)}%`;
        });
      });
      this.el('actt-back').disabled = this.pos <= this._first();
      this.el('actt-next').textContent = (this.pos >= this._last()) ? 'Review ▶' : 'Next ▶';
      this._syncFlagBtn();
      this._syncPalette();
    }

    // Persist the current question's answer/flag. Fire-and-forget: a transient
    // failure must not eject the student from a timed test — the final state is
    // whatever /complete finds on the server, and re-touching the question
    // re-saves it.
    _save() { return this._saveFor(this.pos, this.current.problemId); }

    // Save one question by its own position and id, not whatever is on screen
    // when the request goes out: a grid-in saves on a short delay, and the
    // student may have moved on by then.
    //
    // Through the save queue (createSaveQueue): unchanged answers are not
    // re-sent, a 429 or a dropped connection is retried, and /complete and
    // /next-module wait for it to drain.
    _saveFor(pos, problemId) {
      const st = this.state.get(pos) || {};
      return this.saves.enqueue({
        sessionId: this.sessionId,
        problemId,
        position: pos,
        answer: st.answer != null ? st.answer : null,
        flagged: !!st.flagged,
        seq: st.seq || 0,
        responseTime: Date.now() - this.itemStart,
      });
    }

    // Before a module or the test is submitted: let queued saves land. The
    // submit itself carries the whole answer sheet (applyAnswerSheet on the
    // server), so this is belt and braces — bounded, never a hang.
    async _flushSaves(timeoutMs) {
      if (!this.saves.size()) return true;
      const el = this.el('actt-body');
      if (el) el.innerHTML = '<div class="actt-center">Saving your answers…</div>';
      return this.saves.flush({ timeoutMs });
    }

    toggleFlag() {
      const st = this.state.get(this.pos) || {};
      st.flagged = !st.flagged;
      st.seq = (st.seq || 0) + 1;
      this.state.set(this.pos, st);
      this._save();
      this._syncFlagBtn();
      this._syncPalette();
    }

    /**
     * A student-produced response ("grid-in"): the SAT's typed answer.
     *
     * Behaves like Bluebook's: only digits, one decimal point, one fraction
     * bar and a leading minus can be typed; the field holds 5 characters (6
     * with a minus), so a fraction that won't fit has to go in as a decimal —
     * exactly the decision the real test makes the student take. The preview
     * shows the answer as it will be read (3/4 as a stacked fraction), and the
     * entry rules are one tap away. Grading never happens here; the server
     * compares against the key and its accepted equivalents at /complete.
     */
    _renderGridIn(p) {
      const fig = (p.svg && /^<svg[\s>]/.test(p.svg) && !/<script/i.test(p.svg))
        ? `<div class="actt-fig">${p.svg}</div>` : '';
      const val = this.selected != null ? String(this.selected) : '';
      this.el('actt-body').innerHTML = `
        <div class="actt-q" id="actt-qtext">${stemHtml(keepMath(prettyMath(matrixHtml(escapeHtml(p.content || '')))))}</div>${fig}
        <div class="actt-gi">
          <label class="actt-gilab" for="actt-gin">Your answer</label>
          <input class="actt-gin" id="actt-gin" type="text" inputmode="decimal" autocomplete="off" autocorrect="off" spellcheck="false"
            value="${escapeHtml(val)}" aria-label="Your answer to question ${this._num(this.pos)}" aria-describedby="actt-gihint actt-giprev actt-girules" />
          <div class="actt-giprev" id="actt-giprev" aria-live="polite">${gridInPreviewHtml(val)}</div>
          <div class="actt-gihint" id="actt-gihint" role="status" aria-live="polite"></div>
          <details class="actt-girules" id="actt-girules">
            <summary>How to enter your answer</summary>
            <ul>
              <li>Numbers only — no units, %, $, or commas.</li>
              <li>A fraction or a decimal both work: <b>7/2</b> or <b>3.5</b>. No mixed numbers — <b>2 1/2</b> goes in as <b>5/2</b> or <b>2.5</b>.</li>
              <li>The box fits 5 characters (6 with a minus sign). If a fraction doesn't fit, enter it as a decimal, rounded or cut off to fill the box: <b>2/3</b> → <b>.6666</b> or <b>.6667</b>.</li>
              <li>If more than one answer is correct, enter just one.</li>
            </ul>
          </details>
        </div>`;
      this._labelFigure();
      const input = this.el('actt-gin');
      input.addEventListener('input', () => {
        // A space after a digit is a mixed number on its way ("1 1/2"). Say
        // so, and leave the box as typed — it is not an answer, so nothing is
        // recorded — instead of silently reading it as 11/2.
        const hint = mixedNumberHint(input.value);
        this.el('actt-gihint').textContent = hint || '';
        let clean;
        if (hint) {
          if (input.value.length > 12) input.value = input.value.slice(0, 12);
          this.el('actt-giprev').innerHTML = '<span class="actt-gimuted">Not an answer yet</span>';
          clean = '';
        } else {
          clean = sanitizeGridIn(input.value);
          if (clean !== input.value) input.value = clean;
          this.el('actt-giprev').innerHTML = gridInPreviewHtml(clean);
        }
        if ((clean === '' ? null : clean) === (this.selected != null ? String(this.selected) : null)) return;
        this.selected = clean === '' ? null : clean;
        const st = this.state.get(this.pos) || {};
        st.answer = this.selected;
        st.seq = (st.seq || 0) + 1;
        this.state.set(this.pos, st);
        this._syncPalette();
        const n = this._answeredCount();
        this.el('actt-qpct').textContent = `${n}/${this._count()} answered`;
        this.el('actt-fill').style.width = `${Math.round((n / this._count()) * 100)}%`;
        // Save after a short pause in typing, for THIS question (see _saveFor).
        const pos = this.pos, problemId = p.problemId;
        clearTimeout(this._giTimer);
        this._giPending = () => this._saveFor(pos, problemId);
        this._giTimer = setTimeout(() => this._flushGridIn(), 500);
      });
      this.el('actt-back').disabled = this.pos <= this._first();
      this.el('actt-next').textContent = (this.pos >= this._last()) ? 'Review ▶' : 'Next ▶';
      this._syncFlagBtn();
      this._syncPalette();
    }

    _flushGridIn() {
      clearTimeout(this._giTimer);
      const pending = this._giPending;
      this._giPending = null;
      if (pending) pending();
    }

    // A figure is an inline SVG with no text alternative. Give it one: the
    // item's own <title>/<desc> when it has them, else the labels drawn in it,
    // so a screen-reader user at least hears "Labels: A, B, C, 116°, x°".
    _labelFigure() {
      const svg = this.el('actt-body').querySelector('.actt-fig svg');
      if (!svg) return;
      // The item's written description first (bank field figureAlt), then
      // anything the SVG carries itself.
      const own = svg.querySelector('title, desc');
      let label = (this.current && this.current.figureAlt) || (own && own.textContent.trim());
      if (!label) {
        const parts = Array.prototype.map.call(svg.querySelectorAll('text'), (t) => t.textContent.trim()).filter(Boolean);
        label = parts.length ? `Figure. Labels: ${parts.join(', ')}` : 'Figure for this question';
      }
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', label);
      this._wireFigureZoom(svg, label);
    }

    // Tap a figure to see it full size. A phone caps the inline figure at
    // about 160px so the choices stay on screen, which leaves small labels and
    // tick marks hard to read. The real tests zoom the whole screen (Bluebook)
    // or offer a magnifier (ACT); this is the one-tap version of both. The
    // clock keeps running, as it does there.
    _wireFigureZoom(svg, label) {
      const fig = svg.closest('.actt-fig');
      if (!fig || fig.querySelector('.actt-figzoom')) return;
      // The button sits under the figure's own corner — never over the
      // figure, where it hid a label — not at the edge of the full-width row.
      const wrap = document.createElement('span');
      wrap.className = 'actt-figwrap';
      svg.parentNode.insertBefore(wrap, svg);
      wrap.appendChild(svg);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'actt-figzoom';
      btn.setAttribute('aria-label', 'Enlarge figure');
      btn.innerHTML = '<span aria-hidden="true">⤢</span> Enlarge';
      wrap.appendChild(btn);
      const open = () => this._openFigureZoom(svg, label, btn);
      btn.addEventListener('click', open);
      svg.addEventListener('click', open);
    }

    _openFigureZoom(svg, label, returnFocus) {
      this._closeFigureZoom();
      const big = svg.cloneNode(true);
      // Scale by viewBox, not the fixed pt size the renderer stamped on it.
      if (!big.getAttribute('viewBox')) {
        const w = parseFloat(big.getAttribute('width'));
        const h = parseFloat(big.getAttribute('height'));
        if (w && h) big.setAttribute('viewBox', `0 0 ${w} ${h}`);
      }
      big.removeAttribute('width');
      big.removeAttribute('height');
      big.removeAttribute('style');
      big.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      const layer = document.createElement('div');
      layer.className = 'actt-zoom';
      layer.setAttribute('role', 'dialog');
      layer.setAttribute('aria-modal', 'true');
      layer.setAttribute('aria-label', 'Enlarged figure');
      const panel = document.createElement('div');
      panel.className = 'actt-zoom-panel';
      panel.appendChild(big);
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'actt-zoom-x';
      x.setAttribute('aria-label', 'Close enlarged figure');
      x.textContent = '×';
      panel.appendChild(x);
      layer.appendChild(panel);
      const close = () => this._closeFigureZoom();
      x.addEventListener('click', close);
      layer.addEventListener('click', (e) => { if (e.target === layer) close(); });
      this._zoomKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
      document.addEventListener('keydown', this._zoomKey, true);
      this._zoomReturn = returnFocus || null;
      (this.overlay || document.body).appendChild(layer);
      this._zoomLayer = layer;
      x.focus();
    }

    _closeFigureZoom() {
      if (!this._zoomLayer) return;
      this._zoomLayer.remove();
      this._zoomLayer = null;
      if (this._zoomKey) document.removeEventListener('keydown', this._zoomKey, true);
      this._zoomKey = null;
      const back = this._zoomReturn;
      this._zoomReturn = null;
      if (back && back.isConnected) back.focus();
    }

    _syncFlagBtn() {
      const st = this.state.get(this.pos) || {};
      const btn = this.el('actt-flag');
      if (btn) {
        btn.disabled = false;
        btn.classList.toggle('on', !!st.flagged);
        btn.setAttribute('aria-pressed', String(!!st.flagged));
        btn.textContent = st.flagged ? '🚩 Flagged' : '🚩 Flag';
      }
    }

    // ── Question palette — the "go anywhere" map, like the real ACT's ──
    _buildPalette() {
      const pal = this.el('actt-pal');
      pal.classList.remove('open');
      let cells = '';
      for (let i = this._first(); i <= this._last(); i++) cells += `<button class="actt-cell" data-pos="${i}">${this._num(i)}</button>`;
      pal.innerHTML = cells;
      pal.querySelectorAll('.actt-cell').forEach((c) => {
        // Picking a question closes the list, like the real ACT's: left open,
        // it pushed choices C and D below the fold on figure items.
        c.addEventListener('click', () => {
          pal.classList.remove('open');
          this.el('actt-map').setAttribute('aria-expanded', 'false');
          this.goTo(parseInt(c.getAttribute('data-pos'), 10));
        });
      });
      this._syncPalette();
    }

    _syncPalette() {
      const paint = (root) => {
        if (!root) return;
        root.querySelectorAll('.actt-cell').forEach((c) => {
          const pos = parseInt(c.getAttribute('data-pos'), 10);
          const st = this.state.get(pos) || {};
          const answered = st.answer != null || !!st.answered;
          c.classList.toggle('ans', answered);
          c.classList.toggle('flag', !!st.flagged);
          c.classList.toggle('cur', pos === this.pos);
          c.setAttribute('aria-label', `Question ${this._num(pos)}, ${answered ? 'answered' : 'not answered'}${st.flagged ? ', flagged' : ''}`);
          if (pos === this.pos) c.setAttribute('aria-current', 'step'); else c.removeAttribute('aria-current');
        });
      };
      paint(this.el('actt-pal'));
      paint(this.el('actt-body'));   // review screen embeds its own palette
    }

    // ── Review screen — shown before submitting, like the online ACT ──
    showReview() {
      this._flushGridIn();
      const answered = this._answeredCount();
      const unanswered = this._count() - answered;
      let flagged = 0;
      this.state.forEach((s, pos) => { if (s.flagged && pos >= this._first() && pos <= this._last()) flagged += 1; });
      const more = this._moreModules();
      let cells = '';
      for (let i = this._first(); i <= this._last(); i++) cells += `<button class="actt-cell" data-pos="${i}">${this._num(i)}</button>`;
      this.el('actt-foot').style.display = 'none';
      this.el('actt-progwrap').style.display = 'none';
      this.el('actt-pal').classList.remove('open');
      this.el('actt-body').innerHTML = `
        <div class="actt-center" style="padding:14px 4px 4px">
          <h2 style="margin:0 0 8px;font-size:20px">${more ? `Review Module ${this.mod.current}` : 'Review before you submit'}</h2>
          <div class="actt-sub">${answered} answered · ${unanswered} unanswered${flagged ? ` · ${flagged} flagged 🚩` : ''}</div>
          ${unanswered ? `<div style="font-size:13px;color:#c0392b;margin-bottom:6px">Unanswered questions count as wrong — on the real ${this.exam.name} there’s no penalty for guessing.</div>` : ''}
          <div class="actt-legend"><span>▢ unanswered</span><span style="color:#764ba2">▣ answered</span><span>⚑ flagged</span></div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;justify-content:center;max-width:540px;margin:0 auto">${cells}</div>
        <div style="text-align:center;margin-top:20px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
          <button class="actt-btn actt-skip" id="actt-keepgoing">◀ Keep working</button>
          <button class="actt-btn actt-next" id="actt-submit-test">${more ? `Submit Module ${this.mod.current}` : 'Submit test'}</button>
        </div>`;
      this.el('actt-body').querySelectorAll('.actt-cell').forEach((c) => {
        c.addEventListener('click', () => this.goTo(parseInt(c.getAttribute('data-pos'), 10)));
      });
      this.el('actt-keepgoing').addEventListener('click', () => {
        let firstUn = 0;
        for (let i = this._first(); i <= this._last(); i++) {
          const st = this.state.get(i) || {};
          if (st.answer == null && !st.answered) { firstUn = i; break; }
        }
        this.goTo(firstUn || this.pos);
      });
      this.el('actt-submit-test').addEventListener('click', () => (more ? this._confirmNextModule() : this.complete()));
      this._syncPalette();
    }

    // "You can't come back": the one decision Module 1 asks the student to
    // make. The real SAT moves on without asking; a practice test should say
    // so plainly before it happens.
    _confirmNextModule() {
      const nextN = this.mod.current + 1;
      this.el('actt-body').innerHTML = `
        <div class="actt-center" style="padding:24px 8px">
          <h2 style="margin:0 0 10px;font-size:20px">Ready for Module ${nextN}?</h2>
          <p style="max-width:440px;margin:0 auto 18px;line-height:1.5">Once Module ${nextN} starts, you can't go back to Module ${this.mod.current}.
          Module ${nextN} has 22 questions and its own 35-minute clock. How you did on Module ${this.mod.current} decides whether it's the harder or the easier version — just like the real ${this.exam.name}.</p>
          <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
            <button class="actt-btn actt-skip" id="actt-backtomod">◀ Back to Module ${this.mod.current}</button>
            <button class="actt-btn actt-next" id="actt-startnext">Start Module ${nextN}</button>
          </div>
        </div>`;
      this.el('actt-backtomod').addEventListener('click', () => this.showReview());
      this.el('actt-startnext').addEventListener('click', () => this.nextModule(false));
    }

    /**
     * Close this module and open the next (POST /next-module). The server
     * grades the module privately and picks the route; the runner just gets
     * the next module's range and clock. `timedOut`: the clock ran out, so
     * say so briefly instead of asking.
     */
    async nextModule(timedOut) {
      this._closeFigureZoom();
      if (this._advancing) return;
      this._advancing = true;
      this._flushGridIn();
      this._clearTimer();
      this._hideCalc();
      this.el('actt-foot').style.display = 'none';
      this.el('actt-progwrap').style.display = 'none';
      const pal = this.el('actt-pal');
      if (pal) pal.classList.remove('open');
      // Let any queued answer saves land first (bounded: the sheet below
      // carries every answer anyway).
      await this._flushSaves(timedOut ? 6000 : 15000);
      const startingMsg = `${timedOut ? `Time's up for Module ${this.mod.current}. ` : ''}Starting Module ${this.mod.current + 1}…`;
      this.el('actt-body').innerHTML = `<div class="actt-center">${startingMsg}</div>`;
      try {
        const answers = [];
        this.state.forEach((st, position) => {
          if (position >= this._first() && position <= this._last() && st && (st.answer != null || st.flagged || st.seq)) {
            answers.push({ position, answer: st.answer != null ? st.answer : null, flagged: !!st.flagged, seq: st.seq || 0 });
          }
        });
        // A guest's earlier tests in this browser, so Module 2 stays fresh too.
        const nextBody = { sessionId: this.sessionId, answers };
        if (this.guest) nextBody.previous = readGuestHistory(this.exam);
        const res = await this._postWithRetry('/next-module', nextBody, (ms) => {
          this.el('actt-body').innerHTML = `<div class="actt-center">${startingMsg}<br><small>The server is busy — trying again in ${Math.ceil(ms / 1000)} seconds. Your answers are safe.</small></div>`;
        });
        const data = res.body;
        if (res.status === 429 || res.status === 0 || res.status >= 500) throw new Error('Could not reach the server to start the next module.');
        if (data && data.abandoned) { this._advancing = false; return this.complete(); }
        if (data && data.lastModule) { this._advancing = false; return this.complete(); }
        if (!data || !data.module) throw new Error((data && data.message) || 'Could not start the next module.');
        if (timedOut) await new Promise((r) => setTimeout(r, 1200));
        this.mod = data.module;
        this.total = data.totalItems || this.total;
        this.state = new Map();
        this._buildPalette();
        this.deadline = Date.now() + (data.remainingSeconds != null ? data.remainingSeconds : 35 * 60) * 1000;
        this.el('actt-progwrap').style.display = '';
        this.el('actt-foot').style.display = 'flex';
        this._advancing = false;
        await this.goTo(this._first());
        this._startTimer();
      } catch (e) {
        this._advancing = false;
        this.el('actt-body').innerHTML = `<div class="actt-err">${escapeHtml(e.message || 'Could not start the next module.')}<br><button class="actt-btn actt-next" id="actt-retrynext" style="margin-top:12px">Try again</button></div>`;
        this.el('actt-retrynext').addEventListener('click', () => this.nextModule(false));
      }
    }

    // One submission at a time: the clock, a refused save ("time is up") and
    // the Submit button can all ask for it while it is already under way.
    async complete() {
      if (this._completing) return;
      this._completing = true;
      try { await this._complete(); } finally { this._completing = false; }
    }

    async _complete() {
      this._closeFigureZoom();
      this._setRunning(false);
      this._flushGridIn();
      this._stopTimer();
      this._hideCalc();   // done answering — the calc has no place on the results screen
      this._showTestTools(false);   // nor do the Calc / Reference buttons
      this._clearTimer();
      this.el('actt-progwrap').style.display = 'none';
      this.el('actt-foot').style.display = 'none';
      const pal = this.el('actt-pal');
      if (pal) { pal.classList.remove('open'); pal.innerHTML = ''; }
      // Queued answer saves land first (bounded: the sheet below carries
      // every answer, so a save that still can't get through is not lost).
      await this._flushSaves(this.deadline && Date.now() >= this.deadline ? 6000 : 15000);
      this.el('actt-body').innerHTML = '<div class="actt-center">Scoring…</div>';
      try {
        // The answer sheet on screen is the answer sheet that gets graded. Every
        // click saved as it happened, but a save can fail or land out of order and
        // the student cannot tell — the screen still shows their pick. Submitting
        // the whole sheet lets the server take it as final (see applyAnswerSheet).
        const answers = [];
        this.state.forEach((st, position) => {
          if (st && (st.answer != null || st.flagged || st.seq)) {
            answers.push({ position, answer: st.answer != null ? st.answer : null, flagged: !!st.flagged, seq: st.seq || 0 });
          }
        });
        const res = await this._postWithRetry('/complete', { sessionId: this.sessionId, answers }, (ms) => {
          this.el('actt-body').innerHTML = `<div class="actt-center">Scoring…<br><small>The server is busy — trying again in ${Math.ceil(ms / 1000)} seconds. Your answers are safe.</small></div>`;
        });
        if (res.status === 429 || res.status === 0 || res.status >= 500) {
          this.el('actt-body').innerHTML = `<div class="actt-err">We couldn't reach the server to score your test. Your answers are saved.<br><button class="actt-btn actt-next" id="actt-retrycomplete" style="margin-top:12px">Try again</button></div>`;
          this.el('actt-retrycomplete').addEventListener('click', () => this.complete());
          return;
        }
        const data = res.body;
        if (!this.guest && data && (data.success || data.abandoned)) writeActive(this.exam, null);
        if (this.guest && data && data.abandoned) writeGuest(this.exam, null);
        if (this.guest && data && data.success) {
          const g = readGuest(this.exam);
          if (g) writeGuest(this.exam, Object.assign({}, g, { status: 'completed', completedAt: Date.now() }));
          this.renderGuestResults(data.report || {});
          return;
        }
        if (data && data.abandoned) {
          // The clock ran out while nobody was here. Not an attempt, not scored —
          // never a "7" on the trend line. Offer a fresh start.
          this.sessionId = null;
          this.state = new Map();
          this.el('actt-body').innerHTML = `
            <div class="actt-center">
              <div style="font-size:15px;line-height:1.5;max-width:420px;margin:0 auto">${escapeHtml(data.message || "That test's clock ran out while you were away, so it wasn't scored.")}</div>
              <div style="margin-top:18px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
                <button class="actt-btn actt-next" id="actt-fresh">Start a fresh test</button>
                <button class="actt-btn actt-skip" id="actt-done">Close</button>
              </div>
            </div>`;
          this.el('actt-fresh').addEventListener('click', () => this.open());
          this.el('actt-done').addEventListener('click', () => this.close());
          return;
        }
        // The baseline is now scored and the course retargeted server-side. Mark
        // it so close() lets the course begin teaching — only on a real
        // completion, never on a cancelled/closed test.
        this._completed = true;
        if (this.exam.courseId) this._refreshCourseCards(data && data.actPrepSessionId);
        // On a RE-TEST the payoff is the COMPARISON, so lead with growth instead
        // of a standalone score. (The first/baseline test has nothing to compare
        // against, so it falls through to the single-test results below.)
        try {
          const hist = await api(this.exam.apiBase + '/history');
          if (hist && (hist.attempts || []).filter((a) => a.scaledScore != null && !a.incomplete).length >= 2) {
            this.renderProgress(hist);
            return;
          }
        } catch (e) { /* fall through to single-test results */ }
        const r = (data && data.report) || {};
        this.el('actt-body').innerHTML = `
          ${this._scoreHeadHtml(r)}
          ${this._missedListHtml(r)}
          <div style="text-align:center;margin-top:22px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
            <button class="actt-btn actt-next" id="actt-tutor">📤 Review with my tutor</button>
            <button class="actt-btn actt-skip" id="actt-progress">📈 My progress</button>
            <button class="actt-btn actt-skip" id="actt-retake">Take another</button>
            <button class="actt-btn actt-skip" id="actt-done">Done</button>
          </div>`;
        this.el('actt-done').addEventListener('click', () => this.close());
        this.el('actt-retake').addEventListener('click', () => { this.sessionId = null; this.open(); });
        this.el('actt-tutor').addEventListener('click', () => this.reviewWithTutor(data, r));
        this.el('actt-progress').addEventListener('click', () => this.showProgress());
      } catch (e) {
        this.el('actt-body').innerHTML = `<div class="actt-err">${e.message || 'Could not score the test.'}</div>`;
      }
    }

    // "Likely range 21–25": a single sitting is an estimate, and saying so
    // beside the number keeps a 23 from reading as a prediction.
    // Always shown when the server sends one: a range that collapses onto a
    // scale end used to vanish, so a near-perfect paper read as more certain
    // than any other score (external PSAT test report, 2026-10-13).
    _rangeHtml(r) {
      const g = r && r.scaledRange;
      if (!g || g.low == null || g.high == null) return '';
      const ends = String(this.exam.scale || '').split('–').map(Number);
      const text = g.low !== g.high ? `Likely range ${g.low}–${g.high}`
        : g.high === ends[1] ? `Likely range: the top of the ${this.exam.scale} scale`
          : g.low === ends[0] ? `Likely range: the bottom of the ${this.exam.scale} scale`
            : `Likely range ${g.low}`;
      return `<div class="actt-range" title="Where your score would likely land on another sitting of this test. It is an estimate of ${this.exam.name} performance, not a prediction.">${text}</div>`;
    }

    // Which Module 2 the student earned. The real SAT never says; a tutor
    // would, because it is the single biggest lever on the score.
    _routeHtml(r) {
      if (!r || !r.moduleRoute) return '';
      const msg = r.moduleRoute === 'harder'
        ? 'Your Module 1 earned the harder Module 2 — the route the top scores come from.'
        : 'Module 2 was the easier version. A stronger Module 1 unlocks the harder module, which is where the higher scores are.';
      return `<div class="actt-route">${msg}</div>`;
    }

    // Score + category bars — the top of every results screen (signed-in,
    // guest, and claimed).
    _scoreHeadHtml(r) {
      const cats = Object.entries(r.byCategory || {}).map(([k, v]) => {
        const pct = v.total ? Math.round((v.correct / v.total) * 100) : 0;
        const name = escapeHtml(this.catLabel(k));
        return `<div class="actt-cat"><span class="actt-catname">${name}</span><span class="actt-catbar"><span class="actt-catfill" style="width:${pct}%"></span></span><span class="actt-catpct">${v.correct}/${v.total}</span></div>`;
      }).join('');
      // Finished in under a quarter of the time: the number is not an
      // estimate of anything, and the screen must not present it as one.
      const rushed = rushedNote(r);
      return `
          <div class="actt-center" style="padding-bottom:12px">
            <div class="actt-score${rushed ? ' rushed' : ''}">${r.scaledScore != null ? r.scaledScore : '—'}</div>
            <div class="actt-scorelab">${rushed ? 'Score on this attempt' : `Estimated ${this.exam.name} Math score${r.scaledApproximate ? ' (approx.)' : ''}`}</div>
            ${rushed ? `<div class="actt-rushed">${escapeHtml(rushed)}<br><span style="font-weight:400">A practice score only means something at test pace. Take it again with the full ${escapeHtml(String(r.timeLimitMinutes || this.exam.minutes))} minutes for a real estimate.</span></div>` : this._rangeHtml(r)}
            ${this._routeHtml(r)}
            <div class="actt-sub">${r.rawScore}/${r.totalItems} correct · ${r.accuracy}%${r.durationMinutes != null ? ' · ' + r.durationMinutes + (r.timeLimitMinutes ? ` of ${r.timeLimitMinutes}` : '') + ' min' : ''}</div>
            ${plannedLine(r)}
          </div>
          <div style="max-width:520px;margin:0 auto">${cats}</div>`;
    }

    /**
     * The guest results — the hook. Score and categories are free; WHICH
     * questions were missed is not. The server never sends that list to a
     * guest (routes/actTest.js buildGuestReport), so the blurred rows below
     * are decoration, not hidden data.
     */
    renderGuestResults(r) {
      const missed = Number(r.missedCount) || 0;
      // Remembered with the guest record so signup and onboarding can say
      // "your results are saved" with the numbers (public/js/act-handoff.js).
      const g = readGuest(this.exam);
      if (g) writeGuest(this.exam, Object.assign({}, g, { score: r.scaledScore != null ? r.scaledScore : null, missed }));
      const rows = '<div class="actt-lockrow" style="width:72%"></div><div class="actt-lockrow" style="width:48%"></div>'
        + '<div class="actt-lockrow" style="width:64%"></div><div class="actt-lockrow" style="width:40%"></div>'
        + '<div class="actt-lockrow" style="width:58%"></div>';
      const lock = missed > 0
        ? `<div class="actt-lock">
            <div class="actt-lockrows" aria-hidden="true">${rows}</div>
            <div class="actt-lockover">
              <div class="actt-lockh">🔒 You missed ${missed} question${missed === 1 ? '' : 's'}</div>
              <div class="actt-lockp">Create a free account to see exactly which ones, grouped by skill, then work through each one with your AI tutor until it clicks.</div>
              <a class="actt-cta" href="/signup.html?from=${this.exam.key}" id="actt-signup">See what I missed — free</a>
              <div class="actt-cta2">Already have an account? <a href="/login.html" id="actt-login">Log in</a></div>
            </div>
          </div>`
        : `<div class="actt-lock" style="padding:18px 16px;text-align:center">
            <div class="actt-lockh">A perfect section 🎯</div>
            <div class="actt-lockp" style="margin:6px auto 12px">Create a free account to save this score and get a fresh test that pushes you further.</div>
            <a class="actt-cta" href="/signup.html?from=${this.exam.key}" id="actt-signup">Save my score — free</a>
          </div>`;
      const short = r.shortForm
        ? `<div style="font-size:11.5px;color:#8578ab;margin-top:10px;text-align:center">This form ran ${r.totalItems} questions instead of ${r.blueprintItems}, so the score is projected from fewer items.</div>`
        : '';
      this._showTestTools(false);
      this.el('actt-body').innerHTML = `
          ${this._scoreHeadHtml(r)}
          ${lock}
          ${short}
          <div style="font-size:11.5px;color:#999;margin-top:12px;text-align:center">Your results are saved in this browser for 14 days — sign up here to keep them.</div>
          <div style="text-align:center;margin-top:16px">
            <button class="actt-btn actt-skip" id="actt-done">Close</button>
          </div>`;
      this.el('actt-done').addEventListener('click', () => this.close());
    }

    /** Public page: is there a finished guest test in this browser to reopen? */
    hasGuestResults() {
      const g = readGuest(this.exam);
      return !!(this.guest && g && g.status === 'completed' && g.sessionId);
    }

    // Re-show a finished guest test's (locked) results. /complete on a scored
    // guest test returns the stored report without regrading.
    async reopenGuestResults() {
      const g = readGuest(this.exam);
      if (!g || !g.sessionId) return this.open();
      this._mount();
      this._show();
      this._clearTimer();
      this._showTestTools(false);
      this.el('actt-progwrap').style.display = 'none';
      this.el('actt-foot').style.display = 'none';
      this.el('actt-body').innerHTML = '<div class="actt-center">Loading your results…</div>';
      const data = await this._api('/complete', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: g.sessionId, answers: [] }),
      }).catch(() => null);
      if (data && data.success) return this.renderGuestResults(data.report || {});
      writeGuest(this.exam, null);   // expired or gone: start over
      return this.open();
    }

    /**
     * Signed in, with a finished guest test from this browser: attach it to
     * the account and show the FULL results — the payoff of the signup the
     * guest results asked for. Safe to call on every chat.html load: it does
     * nothing unless a completed guest test is waiting, forgets an
     * unfinished one (a signed-in student takes tests in-app), and forgets
     * the record once the server has answered either way.
     */
    async claimGuestTest() {
      const g = readGuest(this.exam);
      if (!g) return false;
      if (g.status !== 'completed' || !g.sessionId || !g.token) { writeGuest(this.exam, null); return false; }
      let data;
      try {
        data = await api(this.exam.apiBase + '/claim', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: g.sessionId, guestToken: g.token }),
        });
      } catch (e) {
        return false;   // network blip: keep the record, try on the next load
      }
      if (!data || !data.success) {
        // Only a definitive "gone" (claimed elsewhere, expired, bad token)
        // forgets the record; a server error keeps it for the next load.
        if (data && data.gone) writeGuest(this.exam, null);
        return false;
      }
      writeGuest(this.exam, null);
      this.renderClaimedResults(data);
      return true;
    }

    renderClaimedResults(data) {
      const r = data.report || {};
      this._mount();
      this._stopTimer();
      this._show();
      this._clearTimer();
      this._showTestTools(false);
      this.el('actt-progwrap').style.display = 'none';
      this.el('actt-foot').style.display = 'none';
      const missed = (r.missedByGroup || []).reduce((n, g) => n + (g.count || 0), 0);
      this.el('actt-body').innerHTML = `
          <div style="text-align:center;font-size:13px;font-weight:600;color:#1a7f43;margin:0 0 6px">✓ Your practice test is saved to your account</div>
          ${this._scoreHeadHtml(r)}
          ${this._missedListHtml(r)}
          <div style="text-align:center;margin-top:22px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
            ${missed ? '<button class="actt-btn actt-next" id="actt-bootcamp">Review my misses with my tutor</button>' : ''}
            <button class="actt-btn actt-skip" id="actt-done">${missed ? 'Later' : 'Done'}</button>
          </div>
          ${missed ? `<div style="font-size:11.5px;color:#8578ab;margin-top:10px;text-align:center">${this.exam.courseId
            ? `This starts your free ${this.exam.name} Math boot camp: your tutor walks you through each question you missed, then you re-test.`
            : 'Your tutor walks you through the skills behind each question you missed.'}</div>` : ''}`;
      this.el('actt-done').addEventListener('click', () => this.close());
      const bc = this.el('actt-bootcamp');
      if (bc) bc.addEventListener('click', () => (this.exam.courseId ? this.startBootcampReview(data, r) : this.reviewWithTutor(data, r)));
    }

    // "Review with my tutor" after a signed-in test. This used to type the
    // score into whatever chat was on screen — usually open tutoring, which
    // knew nothing of the review queue, and for a new account the rapport
    // questions and a placement pitch ("What would you like to work on?").
    // The misses live in the ACT course's bootcamp, so open THAT: the course
    // greeting presents the first missed question.
    reviewWithTutor(data, r) {
      // No prep course for this exam yet: hand the results to the tutor in chat.
      if (!this.exam.courseId) { this.sendToTutor(r); return; }
      const cm = window.courseManager;
      const enrolled = cm && (cm.courseSessions || []).find((s) => s && s.courseId === this.exam.courseId && s.status === 'active');
      const id = (data && data.actPrepSessionId) || (enrolled && enrolled._id) || null;
      if (cm && id && String(cm.activeCourseSessionId) === String(id)) {
        // Already in the ACT course chat: closing hands the turn back to it
        // (close() refreshes the review card, below).
        this.close();
        return;
      }
      this.startBootcampReview({ ...(data || {}), actPrepSessionId: id }, r);
    }

    // Open the ACT boot camp on this test's misses. Enrolling builds the
    // review queue from the claimed test (routes/courseSession.js /enroll →
    // utils/actBootcampSeed.js); an existing enrollment was already seeded
    // by the claim itself. No course manager on the page → hand the results
    // to the tutor in plain chat instead.
    startBootcampReview(data, r) {
      this.close();
      const cm = window.courseManager;
      if (cm && data.actPrepSessionId && typeof cm.activateCourse === 'function') {
        cm.activateCourse(data.actPrepSessionId);
      } else if (cm && typeof cm.enrollInCourse === 'function') {
        cm.enrollInCourse(this.exam.courseId);
      } else {
        this.sendToTutor(r);
      }
    }

    /**
     * "…and what you missed." The score and six category bars never said WHICH
     * questions went wrong — a student had to leave the test and open the chat
     * panel to find out, which fused "see what you missed" into "review with
     * the tutor". Grouped by skill, in the order review will actually work
     * them, so this list and the review rail read the same.
     */
    _missedListHtml(r) {
      const groups = (r && r.missedByGroup) || [];
      if (!groups.length) return '';
      const esc = escapeHtml;
      const rows = groups.map((g) => {
        const nums = g.positions.map((p) => {
          const n = p.position != null ? `#${p.position}` : '—';
          return `<span title="${p.skipped ? 'Skipped' : 'Answered wrong'}" style="display:inline-block;background:${p.skipped ? '#fff4e0' : '#fdecec'};border:1px solid ${p.skipped ? '#f0d9b4' : '#f0b4b4'};color:#6b3030;border-radius:7px;padding:2px 7px;font-size:12px;margin:0 4px 4px 0">${n}</span>`;
        }).join('');
        return `<div style="padding:8px 0;border-bottom:1px solid #eceaf4">
            <div style="font-size:13px;font-weight:600;color:#3a3160;margin-bottom:5px">${esc(g.label)}${g.count > 1 ? ` <span style="font-weight:400;color:#8578ab">· ${g.count} missed</span>` : ''}</div>
            <div>${nums}</div>
          </div>`;
      }).join('');
      const short = r.shortForm
        ? `<div style="font-size:11.5px;color:#8578ab;margin-top:10px">This form ran ${r.totalItems} questions instead of ${r.blueprintItems}, so the score is projected from fewer items.</div>`
        : '';
      return `<div style="max-width:520px;margin:20px auto 0">
          <div style="font-size:13.5px;font-weight:700;color:#3a3160;margin-bottom:4px">What you missed</div>
          <div style="font-size:11.5px;color:#8578ab;margin-bottom:6px">Grouped by skill${this.exam.courseId ? ' — this is the order you\'ll review them in' : ''}.</div>
          ${rows}
          ${short}
        </div>`;
    }

    // Compose a student-voiced results summary and hand it to the chat tutor so
    // the conversation has context and remediation can start on the weak areas.
    buildTutorMessage(r) {
      const head = `I just finished ${this.exam.article} ${this.exam.name} Math practice test — estimated score ${r.scaledScore != null ? r.scaledScore : '?'} (${r.rawScore}/${r.totalItems} correct).`;

      // Prefer EXACT skills (e.g. "Quadratic Equations") over broad categories.
      //
      // Deliberately does NOT name an order. This message used to ask to start
      // "with the weakest", which was a THIRD ordering promise on top of the
      // rail's test order and the queue's own leverage order — and the queue is
      // what actually runs, so the tutor opened on a question the student had
      // just been told would come later. The server's queue decides; the
      // student's opening line only supplies context.
      const skills = (r.weakSkills || []).slice(0, 5);
      if (skills.length) {
        const list = skills.map(s => `${s.name} (missed ${s.missed}/${s.total})`).join(', ');
        return `${head} The specific skills I missed questions on: ${list}. Can we start going over the ones I missed?`;
      }

      // Fallback: category level (if the backend didn't send per-skill data).
      const cats = Object.entries(r.byCategory || {})
        .map(([k, v]) => ({ name: this.catLabel(k), correct: v.correct, total: v.total, pct: v.total ? v.correct / v.total : 1 }))
        .sort((a, b) => a.pct - b.pct)
        .filter(c => c.correct < c.total).slice(0, 2);
      if (!cats.length) {
        return `${head} I got everything right — what should I work on to push my score even higher?`;
      }
      return `${head} My weakest areas were ${cats.map(c => `${c.name} (${c.correct}/${c.total})`).join(' and ')}. Can we start going over the ones I missed?`;
    }

    // The server just reseeded the bootcamp (new round, new misses, new
    // category plan). The sidebar card and the review card only reloaded on
    // page load, so a retest left the sidebar on "Round 1 · Ready to re-test"
    // and the category checkmarks on the FIRST test (external audit,
    // 2026-10-07). Pull both fresh now.
    _refreshCourseCards(actPrepSessionId) {
      try {
        const cm = window.courseManager;
        if (cm && typeof cm.loadMySessions === 'function') cm.loadMySessions();
        const id = actPrepSessionId || (cm && cm.activeCourseSessionId);
        if (id && window.lessonTracker && typeof window.lessonTracker.rehydrate === 'function') window.lessonTracker.rehydrate(id);
      } catch { /* cosmetic: the next page load shows the same state */ }
    }

    sendToTutor(r) {
      const msg = this.buildTutorMessage(r);
      this.close();
      const input = document.getElementById('user-input') || document.getElementById('chat-input');
      const sendBtn = document.getElementById('send-button') || document.querySelector('.send-button');
      if (!input || !sendBtn) { return; }
      // #user-input is a contenteditable div; set text + fire input so the chat
      // picks up the value, then trigger send (mirrors the app's own pattern).
      if (input.isContentEditable) input.textContent = msg; else input.value = msg;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
      setTimeout(() => sendBtn.click(), 60);
    }

    async showProgress() {
      this._mount();
      this._stopTimer();
      this._show();
      this._clearTimer();   // no test running here
      this.el('actt-progwrap').style.display = 'none';
      this.el('actt-foot').style.display = 'none';
      this.el('actt-body').innerHTML = '<div class="actt-center">Loading your progress…</div>';
      try {
        const data = await api(this.exam.apiBase + '/history');
        this.renderProgress(data || { count: 0, attempts: [] });
      } catch (e) {
        this.el('actt-body').innerHTML = `<div class="actt-err">${e.message || 'Could not load your progress.'}</div>`;
      }
    }

    renderProgress(data) {
      // A test that expired while the student was away is not an attempt;
      // /history flags those and they stay off the chart.
      const attempts = (data.attempts || []).filter(a => a.scaledScore != null && !a.incomplete);
      const hiddenCount = (data.attempts || []).length - attempts.length;
      // Turn a history attempt into a report the tutor-handoff can use to open
      // the missed-items review on the newest test's gaps — so the loop continues
      // straight from the growth screen.
      const reportFromAttempt = (a) => ({
        scaledScore: a.scaledScore, rawScore: a.rawScore, totalItems: a.totalItems,
        accuracy: a.totalItems ? Math.round((100 * a.rawScore) / a.totalItems) : 0,
        byCategory: a.byCategory || {},
        weakSkills: Object.entries(a.bySkill || {})
          .filter(([, v]) => v.correct < v.total)
          .map(([id, v]) => ({ skillId: id, name: v.name || id, missed: v.total - v.correct, total: v.total }))
          .sort((x, y) => (y.missed / y.total) - (x.missed / x.total)),
      });
      const backBtns = (reviewReport) => `<div style="text-align:center;margin-top:22px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
          ${reviewReport ? `<button class="actt-btn actt-next" id="actt-review">📤 Review misses with my tutor</button>` : ''}
          <button class="actt-btn actt-skip" id="actt-newtest">Take a test</button>
          <button class="actt-btn actt-skip" id="actt-close2">Close</button>
        </div>`;
      const wire = (reviewReport) => {
        this.el('actt-close2').addEventListener('click', () => this.close());
        this.el('actt-newtest').addEventListener('click', () => { this.sessionId = null; this.open(); });
        if (reviewReport && this.el('actt-review')) this.el('actt-review').addEventListener('click', () => this.reviewWithTutor(null, reviewReport));
      };

      if (attempts.length === 0) {
        this.el('actt-body').innerHTML = `<div class="actt-center">You haven't completed a practice test yet.<br><small>Take one to start tracking your growth.</small></div>${backBtns()}`;
        return wire();
      }
      if (attempts.length === 1) {
        const a = attempts[0];
        const rev = reportFromAttempt(a);
        this.el('actt-body').innerHTML = `
          <div class="actt-center"><div class="actt-score">${a.scaledScore}</div><div class="actt-scorelab">Your first ${this.exam.name} Math score (approx.)</div>
          <div class="actt-sub">Take the test again after some practice to see your growth here.</div></div>${backBtns(rev.weakSkills.length ? rev : null)}`;
        return wire(rev.weakSkills.length ? rev : null);
      }

      const latest = attempts[attempts.length - 1];
      // The comparison is computed server-side (utils/actProgress.js): first
      // and latest on the SAME form, and a category delta only where the
      // category has enough questions for one to mean anything. Older servers
      // send no comparison — fall back to a plain first-vs-latest.
      const cmp = data.comparison || null;
      const first = attempts[0];
      const delta = cmp ? cmp.delta : latest.scaledScore - first.scaledScore;
      const deltaChip = (d, caveat) => {
        const v = Number(d) || 0;
        const cls = v > 0 ? 'actt-up' : v < 0 ? 'actt-down' : 'actt-same';
        const sign = v > 0 ? `▲ +${v}` : v < 0 ? `▼ ${v}` : '= 0';
        return caveat
          ? `<span class="actt-delta ${cls}" style="opacity:.7" title="${escapeHtml(caveat)}">${sign}</span>`
          : `<span class="actt-delta ${cls}">${sign}</span>`;
      };
      const naChip = (why) => `<span class="actt-delta actt-same" title="${escapeHtml(why)}">n/a</span>`;

      let catRows;
      if (cmp && Array.isArray(cmp.categories)) {
        catRows = cmp.categories.map((x) => {
          const name = this.catLabel(x.category);
          // A small category still shows its change (6/6 → 1/6 is news), muted,
          // with the caveat on hover; only different forms get n/a.
          const small = x.lowConfidence || x.reason === 'too-few-items';
          const why = small
            ? `Only ${x.latest.total} questions in this category — one question moves it ${Math.round(100 / Math.max(1, x.latest.total))} points, so read a small change with care`
            : 'Different test forms — not comparable';
          const chip = x.comparable ? deltaChip(x.deltaCorrect, small ? why : null) : naChip(why);
          return `
        <div class="actt-cmp">
          <span class="actt-cmpname">${name}</span>
          <span class="actt-cmpval">${x.first.correct}/${x.first.total} → ${x.latest.correct}/${x.latest.total}</span>
          ${chip}
        </div>`;
        }).join('');
      } else {
        const cats = Object.keys(latest.byCategory).filter(c => first.byCategory[c]).map(c => {
          const f = first.byCategory[c], l = latest.byCategory[c];
          return { c, name: this.catLabel(c), f, l };
        });
        catRows = cats.map(x => `
        <div class="actt-cmp">
          <span class="actt-cmpname">${x.name}</span>
          <span class="actt-cmpval">${x.f.correct}/${x.f.total} → ${x.l.correct}/${x.l.total}</span>
        </div>`).join('');
      }

      const trend = attempts.map(a => a.scaledScore).join('  →  ');
      const sinceLabel = cmp && cmp.sameForm === false
        ? 'since your first test (different form — approximate)'
        : 'since your first test';
      const hiddenNote = hiddenCount
        ? `<div style="font-size:11.5px;color:#999;margin-top:6px">${hiddenCount} test${hiddenCount > 1 ? 's' : ''} that expired while you were away ${hiddenCount > 1 ? 'are' : 'is'} not counted.</div>`
        : '';

      this.el('actt-body').innerHTML = `
        <div class="actt-center" style="padding-bottom:6px">
          <div class="actt-score">${latest.scaledScore}</div>
          <div class="actt-scorelab">Latest ${this.exam.name} Math score (approx.)</div>
          <div class="actt-sub">${deltaChip(delta)} &nbsp;${sinceLabel} &nbsp;·&nbsp; ${attempts.length} attempts</div>
          <div class="actt-trend">${trend}</div>
          ${hiddenNote}
        </div>
        <div style="max-width:520px;margin:14px auto 0">
          <div style="font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:#999;margin-bottom:6px;text-align:center">By category · first → latest${cmp ? ' · change in questions right' : ''}</div>
          ${catRows}
        </div>${backBtns(reportFromAttempt(latest).weakSkills.length ? reportFromAttempt(latest) : null)}`;
      wire(reportFromAttempt(latest).weakSkills.length ? reportFromAttempt(latest) : null);
    }
  }

  // Keep a short parenthesized expression — (x − 4)², (2, −3) — on one line
  // instead of breaking it mid-expression on a narrow screen. Runs on
  // already-escaped text, so it only ever adds a span.
  function keepMath(html) {
    return String(html).replace(/\((?:[^()<>]|<\/?su[bp]>){1,40}\)(?:[²³]|<sup>[^<]{1,6}<\/sup>)?/g, '<span class="actt-nw">$&</span>');
  }

  // Matrices as bracketed grids. The banks type them three ways —
  // [[1, 3], [2, 0]], [2 −1; 3 0], and a determinant as lines of |5 −2| —
  // and a junior does not read any of those as a matrix; the ACT draws a grid
  // (external audit, 2026-10-07). Runs on already-escaped text, before
  // prettyMath; a set that does not form a clean rectangle is left as typed.
  function matrixHtml(html) {
    const cell = (c) => c.trim();
    const okCell = (c) => /^[−-]?[\w.]+$/.test(c) || /^[−-]?\d+\/\d+$/.test(c);
    const grid = (rows, det) => {
      const n = rows[0].length;
      if (rows.length < 2 || n < 2 || n > 4 || rows.some((r) => r.length !== n || !r.every(okCell))) return null;
      const label = rows.map((r, i) => `row ${i + 1}: ${r.join(', ')}`).join('; ');
      return `<span class="actt-mat${det ? ' actt-det' : ''}" role="img" aria-label="${det ? 'determinant' : 'matrix'}, ${label}">`
        // A class per column count, not an inline style: keepMath wraps any
        // short (…) it finds, and "repeat(2,auto)" in an attribute would be one.
        + `<span class="actt-matg actt-matc${Math.min(n, 4)}">${rows.flat().map((c) => `<span>${c}</span>`).join('')}</span></span>`;
    };
    let out = String(html)
      // [[a, b], [c, d]]
      .replace(/\[\[([^\[\]]+(?:\],\s*\[[^\[\]]+)+)\]\]/g, (m, body) =>
        grid(body.split(/\],\s*\[/).map((r) => r.split(',').map(cell))) || m)
      // [a b; c d]
      .replace(/\[([^\[\];]+(?:;[^\[\];]+)+)\]/g, (m, body) =>
        grid(body.split(';').map((r) => r.trim().split(/\s+/).map(cell))) || m);
    // |a b| on consecutive lines: a determinant.
    out = out.replace(/(^|\n)((?:\|[^|\n]+\|(?:\n|$)){2,})/g, (m, pre, block) => {
      const rows = block.trim().split('\n').map((l) => l.trim().replace(/^\||\|$/g, '').trim().split(/\s+/).map(cell));
      const g = grid(rows, true);
      return g ? `${pre}${g}${block.endsWith('\n') ? '\n' : ''}` : m;
    });
    return out;
  }

  // One notation on screen, whatever the bank typed: x^7 → x⁷ (as <sup>),
  // log_2 → log₂ (as <sub>), and a hyphen doing a minus sign's job → "−".
  // Display only — grading, the stored items and screen-reader labels keep
  // the original text. Runs on already-escaped text.
  function prettyMath(html) {
    return String(html)
      // Parens around an exponent are eaten only as a PAIR — ^(2/3) → ²ᐟ³. An
      // optional ")" on its own swallowed the group's closing paren, so
      // (x^5)/(x^2) showed as "(x⁵/(x²" and (2.4 × 10^6)(1.2 × 10^4) lost
      // both closers (external audit, 2026-10-05).
      .replace(/\^(?:\(([^()<>]{1,12})\)|([-−]?\d{1,3}|[-−]?[a-z](?![a-z])))/g, (m, a, b) => `<sup>${(a || b).replace(/-/g, '−')}</sup>`)
      .replace(/\b(log|[A-Za-z])_(\d{1,3}|[a-z])\b/g, '$1<sub>$2</sub>')
      .replace(/(^|[\s(\[=,+×÷*/<>≤≥])-(?=[\d.(√πA-Za-z])/g, '$1−')
      .replace(/([\dA-Za-z)²³])\s-\s/g, '$1 − ')
      .replace(/([\d)])-(?=[\d(])/g, '$1−')
      .replace(/(^|[^A-Za-z])([a-z])-(?=\d)/g, '$1$2−');
  }
  // A stem's data table. The banks type tables as pipe-separated lines
  // ("x | 2 | 4 | 6"), which showed as raw text with ragged columns. Two or
  // more consecutive lines with the same number of " | " cells become a real
  // table: first line the header row, first cell of each later line a row
  // header. Absolute value (|x + 3|) never matches — cells need space-pipe-
  // space separators on at least two lines. Runs on already-formatted HTML.
  function stemHtml(html) {
    const lines = String(html).split('\n');
    const cells = (ln) => (/ \| /.test(ln) ? ln.split(' | ').map((c) => c.trim()) : null);
    const out = [];
    for (let i = 0; i < lines.length;) {
      const first = cells(lines[i]);
      let j = i + 1;
      if (first && first.length >= 2) {
        while (j < lines.length && (cells(lines[j]) || []).length === first.length) j++;
      }
      if (first && j - i >= 2) {
        const rows = lines.slice(i, j).map(cells);
        const head = `<tr>${rows[0].map((c) => `<th scope="col">${c}</th>`).join('')}</tr>`;
        const body = rows.slice(1).map((r) => `<tr><th scope="row">${r[0]}</th>${r.slice(1).map((c) => `<td>${c}</td>`).join('')}</tr>`).join('');
        out.push(`<table class="actt-table"><thead>${head}</thead><tbody>${body}</tbody></table>`);
        i = j;
      } else {
        out.push(lines[i]);
        i++;
      }
    }
    // The stem is white-space:pre-wrap: newlines touching a table would
    // render as blank lines around it.
    return out.join('\n').replace(/\n+(<table class="actt-table">)/g, '$1').replace(/(<\/table>)\n+/g, '$1');
  }

  /**
   * The answer-save queue. Every answer and flag change goes through here on
   * its way to POST /save-answer.
   *
   * Saves used to be fire-and-forget: a 429 ("Too many requests") or a
   * dropped connection lost the answer silently — the choice stayed selected
   * on screen, never reached the server, and the report counted the question
   * as skipped (QA on prod, 2026-10-13). This queue:
   *
   *   - DEDUPES: a save whose answer + flag equal what the server already
   *     holds (or what is already queued / on the wire) is not sent at all.
   *   - COALESCES: one pending save per question; a newer change replaces an
   *     unsent older one (the server keeps the higher seq anyway).
   *   - RETRIES: a 429 pauses every save for the server's `retryAfter`; a
   *     network error or 5xx backs off exponentially. Nothing is dropped
   *     except on a definitive refusal (409 time-up / module closed /
   *     question mismatch, 4xx), which is reported through onTerminal.
   *   - FLUSHES: flush() resolves once everything queued has landed (or the
   *     timeout passes), so /complete and /next-module wait for it.
   *
   * Pure logic with injected I/O and clock, so jest can drive it without a
   * DOM (tests/unit/actSaveQueue.test.js).
   *
   * opts.send(entry) → Promise<{ status, body }>   (status 0 = network error)
   */
  function createSaveQueue(opts) {
    opts = opts || {};
    const send = opts.send;
    const now = opts.now || (() => Date.now());
    const setT = opts.setTimeout || ((f, ms) => setTimeout(f, ms));
    const clearT = opts.clearTimeout || ((id) => clearTimeout(id));
    const onStatus = opts.onStatus || (() => {});
    const onTerminal = opts.onTerminal || (() => {});
    const baseDelay = opts.baseDelayMs || 1000;
    const maxDelay = opts.maxDelayMs || 30000;
    const maxRetryAfterMs = opts.maxRetryAfterMs || 600000;   // sanity cap only

    const saved = new Map();     // position → { answer, flagged } the server holds
    const pending = new Map();   // position → entry waiting to go (latest wins)
    const inflight = new Map();  // position → entry on the wire
    let pausedUntil = 0;         // no sends before this (429 or backoff)
    let rateLimited = false;     // the pause came from the server's retryAfter
    let failures = 0;            // consecutive failed sends
    let timer = null;
    let waiters = [];

    const norm = (v) => (v === undefined || v === '' ? null : v);
    const same = (a, b) => !!a && !!b && norm(a.answer) === norm(b.answer) && !!a.flagged === !!b.flagged;
    const latestFor = (pos) => pending.get(pos) || inflight.get(pos) || saved.get(pos) || null;
    const size = () => pending.size + inflight.size;

    function status() {
      const n = size();
      const state = n === 0 ? 'idle' : (failures > 0 ? 'retrying' : 'saving');
      onStatus({ state, pending: n, retryInMs: state === 'retrying' ? Math.max(0, pausedUntil - now()) : 0 });
    }

    function settleWaiters() {
      if (size() > 0) return;
      const ws = waiters;
      waiters = [];
      ws.forEach((w) => w.resolve(true));
    }

    function schedule() {
      if (timer || pending.size === 0) return;
      const delay = Math.max(0, pausedUntil - now());
      timer = setT(() => { timer = null; pump(); }, delay);
    }

    function pump() {
      if (pending.size === 0) { status(); settleWaiters(); return; }
      if (now() < pausedUntil) { schedule(); status(); return; }
      rateLimited = false;
      pending.forEach((entry, pos) => {
        if (inflight.has(pos)) return;   // one request per question on the wire
        pending.delete(pos);
        inflight.set(pos, entry);
        sendOne(entry);
      });
      status();
    }

    function requeue(entry) {
      // A newer change for this question may have queued meanwhile; it wins.
      if (!pending.has(entry.position)) pending.set(entry.position, entry);
    }

    function sendOne(entry) {
      Promise.resolve()
        .then(() => send(entry))
        .catch(() => ({ status: 0, body: null }))
        .then((res) => {
          res = res || { status: 0, body: null };
          inflight.delete(entry.position);
          const code = Number(res.status) || 0;
          if (code >= 200 && code < 300) {
            failures = 0;
            // `stale: true` means a newer save already landed: also done.
            saved.set(entry.position, { answer: norm(entry.answer), flagged: !!entry.flagged });
          } else if (code === 429) {
            failures += 1;
            const secs = Number(res.body && res.body.retryAfter);
            const waitMs = Math.min(maxRetryAfterMs, (Number.isFinite(secs) && secs > 0 ? secs : 5) * 1000);
            pausedUntil = Math.max(pausedUntil, now() + waitMs);
            rateLimited = true;
            requeue(entry);
          } else if (code >= 400 && code < 500) {
            // Definitive: time is up, the module closed, the test is over, or
            // the question changed under us. Retrying cannot help.
            onTerminal(entry, res.body || {}, code);
          } else {
            failures += 1;
            const backoff = Math.min(maxDelay, baseDelay * Math.pow(2, failures - 1));
            pausedUntil = Math.max(pausedUntil, now() + backoff);
            requeue(entry);
          }
          if (pending.size) {
            if (now() < pausedUntil) schedule(); else pump();
          }
          status();
          settleWaiters();
        });
    }

    return {
      /**
       * Queue one question's save. Returns false (and sends nothing) when the
       * answer and flag are what the server holds or will hold already.
       * entry: { position, problemId, answer, flagged, seq, ... }
       */
      enqueue(entry) {
        if (!entry || entry.position == null) return false;
        if (same(latestFor(entry.position), entry)) return false;
        pending.set(entry.position, entry);
        pump();
        return true;
      },
      /** What the server holds for a question (from GET /problem) — the dedupe baseline. */
      markSaved(position, st) {
        if (pending.has(position) || inflight.has(position)) return;
        saved.set(position, { answer: norm(st && st.answer), flagged: !!(st && st.flagged) });
      },
      /** Is this question's on-screen state still on its way to the server? */
      isUnsaved(position) { return pending.has(position) || inflight.has(position); },
      size,
      /**
       * Resolve true once every queued save has landed, false if `timeoutMs`
       * passes first. A backoff pause is skipped (try now); a server-ordered
       * 429 pause is honored.
       */
      flush(flushOpts) {
        const timeoutMs = (flushOpts && flushOpts.timeoutMs) || 20000;
        if (size() === 0) return Promise.resolve(true);
        if (!rateLimited && pausedUntil > now()) {
          pausedUntil = now();
          if (timer) { clearT(timer); timer = null; }
          pump();
        }
        return new Promise((resolve) => {
          const w = { resolve: (v) => { clearT(w.t); resolve(v); } };
          w.t = setT(() => { waiters = waiters.filter((x) => x !== w); resolve(false); }, timeoutMs);
          waiters.push(w);
          settleWaiters();
        });
      },
      /** A new test: forget everything. */
      reset() {
        pending.clear(); inflight.clear(); saved.clear();
        pausedUntil = 0; rateLimited = false; failures = 0;
        if (timer) { clearT(timer); timer = null; }
        const ws = waiters; waiters = []; ws.forEach((w) => w.resolve(true));
        status();
      },
    };
  }

  // "Not a reliable estimate — you finished in N minutes" when a test was
  // submitted in under a quarter of its time limit; null otherwise. The
  // server sends `rushed` (utils/rushedAttempt.js); an older server's report
  // is judged from its rounded minutes.
  // "Your tutor will focus on…" must agree with the list printed under it:
  // the plan takes at most 8 skills, the report lists every skill missed.
  function plannedLine(r) {
    const planned = Number(r && r.plannedSkills) || 0;
    if (!planned) return '';
    const listed = Array.isArray(r.weakSkills) ? r.weakSkills.length : planned;
    const text = listed > planned
      ? `Your tutor will start with the ${planned} skills that cost you the most.`
      : (planned === 1 ? 'Your tutor will now focus on the skill you missed.'
        : `Your tutor will now focus on these ${planned} skills.`);
    return `<div style="font-size:13px;color:#8b6fd6;margin-top:2px">✓ ${text}</div>`;
  }

  function rushedNote(r) {
    if (!r) return null;
    const mins = Number(r.durationMinutes);
    const limit = Number(r.timeLimitMinutes);
    const rushed = r.rushed != null
      ? !!r.rushed
      : (Number.isFinite(mins) && limit > 0 && mins < 0.25 * limit);
    if (!rushed) return null;
    const took = !Number.isFinite(mins) || mins < 1 ? 'less than a minute' : `${mins} minute${mins === 1 ? '' : 's'}`;
    return `Not a reliable estimate — you finished in ${took}.`;
  }

  // Grid-in: a mixed number ("1 1/2") is not an answer the box can hold. The
  // box used to drop the space and read it as 11/2. Returns the hint to show
  // (with the student's own number converted when it is complete), or null.
  function mixedNumberHint(raw) {
    const v = String(raw || '').replace(/−/g, '-');
    // A whole number, a space, then more digits (or nothing yet).
    if (!/^\s*-?\d+\s+(\d|$)/.test(v)) return null;
    const m = v.match(/^\s*(-?)(\d+)\s+(\d+)\s*\/\s*(\d+)\s*$/);
    if (m && Number(m[4]) > 0 && Number(m[3]) < Number(m[4])) {
      const sign = m[1] ? '-' : '';
      const num = Number(m[2]) * Number(m[4]) + Number(m[3]);
      const den = Number(m[4]);
      const dec = num / den;
      const decStr = Math.abs(dec * 10000 - Math.round(dec * 10000)) < 1e-9 ? String(Math.round(dec * 10000) / 10000) : null;
      return `Mixed numbers aren't allowed — enter ${sign}${num}/${den}${decStr ? ` or ${sign}${decStr}` : ''}.`;
    }
    return "Mixed numbers aren't allowed — enter 3/2 or 1.5.";
  }

  // How long to wait before retrying a request the server refused with 429:
  // its own retryAfter (seconds), capped so a student is never told to wait
  // minutes for a page that might be ready in seconds.
  function retryAfterMs(res, capMs) {
    const secs = Number(res && res.body && res.body.retryAfter);
    return Math.min(capMs || 30000, (Number.isFinite(secs) && secs > 0 ? secs : 5) * 1000);
  }

  // Exposed for the unit test of the notation rules.
  if (typeof window !== 'undefined') {
    window.__actCreateSaveQueue = createSaveQueue; window.__actRetryAfterMs = retryAfterMs;
    window.__actRushedNote = rushedNote; window.__actMixedNumberHint = mixedNumberHint;
    window.__actPrettyMath = prettyMath; window.__actStemHtml = stemHtml; window.__actMatrixHtml = matrixHtml;
    window.__actSanitizeGridIn = sanitizeGridIn; window.__actGridInPreviewHtml = gridInPreviewHtml;
  }

  // ── Grid-in helpers (SAT student-produced response) ──
  // What the box accepts as you type: digits, a "-" only in front, and
  // EITHER one "." (a decimal) OR one "/" (a fraction) — never both, because
  // the grader reads 7/2.0 as no number at all. 5 characters, or 6 when the
  // first is a minus.
  function sanitizeGridIn(raw) {
    let out = '';
    for (const ch of String(raw || '').replace(/−/g, '-')) {
      if (/\d/.test(ch)) out += ch;
      else if (ch === '-' && out === '') out += ch;
      else if (ch === '.' && !out.includes('.') && !out.includes('/')) out += ch;
      else if (ch === '/' && !out.includes('/') && !out.includes('.') && /\d$/.test(out)) out += ch;
    }
    const max = out.startsWith('-') ? 6 : 5;
    return out.slice(0, max);
  }

  // The answer as it will be read: a fraction stacked, a negative with a
  // real minus sign. An entry that is not a finished number yet ("3/", "-")
  // says so instead of guessing.
  function gridInPreviewHtml(val) {
    const v = String(val || '');
    if (!v) return '<span class="actt-gimuted">Answer preview appears here</span>';
    const neg = v.startsWith('-');
    const body = neg ? v.slice(1) : v;
    const sign = neg ? '−' : '';
    const num = /^(\d+\.?\d*|\.\d+)$/;
    if (num.test(body)) return `Answer preview: <b>${sign}${escapeHtml(body)}</b>`;
    const f = body.split('/');
    if (f.length === 2 && /^\d+$/.test(f[0]) && /^\d+$/.test(f[1])) {
      if (Number(f[1]) === 0) return '<span class="actt-giwarn">A fraction can’t have 0 on the bottom.</span>';
      return `Answer preview: <b>${sign}<span class="actt-frac" role="math" aria-label="${escapeHtml(sign + f[0] + ' over ' + f[1])}"><span>${escapeHtml(f[0])}</span><span>${escapeHtml(f[1])}</span></span></b>`;
    }
    return '<span class="actt-giwarn">Finish the number — this isn’t a complete answer yet.</span>';
  }

  // The SAT's reference sheet (the formulas and facts the test provides).
  // The SAT's reference sheet — the formulas AND the labeled figures that
  // say what each letter means (which side is ℓ, w, h; which leg of a
  // 30°-60°-90° is x√3). Formulas alone left that ambiguous (QA, 2026-10-13).
  // Inline SVG drawn in currentColor so it reads in both themes.
  const REF_FIG = (label, caption, formula, body) =>
    `<figure><svg viewBox="0 0 120 90" role="img" aria-label="${label}">${body}</svg><figcaption><b>${caption}</b><br>${formula}</figcaption></figure>`;
  const RIGHT = (x, y, dx, dy) => `<path class="s" d="M${x + dx} ${y} L${x + dx} ${y + dy} L${x} ${y + dy}" />`;
  const REFERENCE_SHEET_HTML = `
    <div class="actt-refgrid">
      ${REF_FIG('Circle with radius r', 'Circle', 'A = πr²<br>C = 2πr',
        '<circle class="s" cx="60" cy="45" r="32"/><circle cx="60" cy="45" r="2" fill="currentColor"/><line class="s" x1="60" y1="45" x2="92" y2="45"/><text x="72" y="40">r</text>')}
      ${REF_FIG('Rectangle with length l and width w', 'Rectangle', 'A = ℓw',
        '<rect class="s" x="18" y="22" width="84" height="46"/><text x="56" y="83">ℓ</text><text x="106" y="50">w</text>')}
      ${REF_FIG('Triangle with base b and height h drawn as a dashed line', 'Triangle', 'A = ½bh',
        '<polygon class="s" points="14,72 106,72 74,14"/><line class="d" x1="74" y1="14" x2="74" y2="72"/>' + '<path class="s" d="M74 64 L82 64 L82 72"/>' + '<text x="78" y="46">h</text><text x="56" y="86">b</text>')}
      ${REF_FIG('Right triangle with legs a and b and hypotenuse c', 'Right triangle', 'c² = a² + b²',
        '<polygon class="s" points="22,72 100,72 22,18"/>' + RIGHT(22, 64, 8, 8) + '<text x="10" y="50">a</text><text x="58" y="86">b</text><text x="64" y="40">c</text>')}
      ${REF_FIG('30-60-90 triangle: the side opposite 30 degrees is x, opposite 60 degrees is x root 3, the hypotenuse is 2x', 'Special right triangle', '30°-60°-90°',
        '<polygon class="s" points="22,74 102,74 22,28"/>' + RIGHT(22, 66, 8, 8) + '<text x="10" y="56">x</text><text x="48" y="88">x√3</text><text x="64" y="44">2x</text><text class="n" x="62" y="71">30°</text><text class="n" x="25" y="50">60°</text>')}
      ${REF_FIG('45-45-90 triangle: both legs are s, the hypotenuse is s root 2', 'Special right triangle', '45°-45°-90°',
        '<polygon class="s" points="26,74 84,74 26,16"/>' + RIGHT(26, 66, 8, 8) + '<text x="14" y="50">s</text><text x="52" y="88">s</text><text x="58" y="40">s√2</text><text class="n" x="52" y="71">45°</text><text class="n" x="29" y="47">45°</text>')}
      ${REF_FIG('Rectangular prism with length l, width w and height h', 'Rectangular prism', 'V = ℓwh',
        '<rect class="s" x="16" y="34" width="62" height="42"/><path class="s" d="M16 34 L40 16 L102 16 L102 58 L78 76 M78 34 L102 16"/><path class="d" d="M40 16 L40 58 L102 58 M40 58 L16 76"/>' + '<text x="44" y="89">ℓ</text><text x="92" y="74">w</text><text x="5" y="58">h</text>')}
      ${REF_FIG('Cylinder with radius r and height h', 'Cylinder', 'V = πr²h',
        '<ellipse class="s" cx="60" cy="18" rx="34" ry="8"/><path class="s" d="M26 18 L26 70 A34 8 0 0 0 94 70 L94 18"/><path class="d" d="M26 70 A34 8 0 0 1 94 70"/><line class="s" x1="60" y1="18" x2="94" y2="18"/><circle cx="60" cy="18" r="1.6" fill="currentColor"/><text x="74" y="31">r</text><text x="99" y="48">h</text>')}
      ${REF_FIG('Sphere with radius r', 'Sphere', 'V = (4/3)πr³',
        '<circle class="s" cx="60" cy="45" r="32"/><path class="d" d="M28 45 A32 9 0 0 1 92 45"/><path class="s" d="M28 45 A32 9 0 0 0 92 45"/><line class="s" x1="60" y1="45" x2="82.6" y2="22.4"/><circle cx="60" cy="45" r="2" fill="currentColor"/><text x="62" y="30">r</text>')}
      ${REF_FIG('Cone with radius r and height h', 'Cone', 'V = (1/3)πr²h',
        '<path class="s" d="M26 68 L60 10 L94 68 A34 12 0 0 1 26 68"/><path class="d" d="M26 68 A34 12 0 0 1 94 68"/><line class="d" x1="60" y1="10" x2="60" y2="68"/><line class="s" x1="60" y1="68" x2="94" y2="68"/><text x="64" y="44">h</text><text x="74" y="78">r</text>')}
      ${REF_FIG('Rectangular pyramid with base length l, base width w and height h', 'Pyramid', 'V = (1/3)ℓwh',
        '<path class="s" d="M16 74 L78 74 L102 56 M16 74 L58 12 L78 74 M58 12 L102 56"/><path class="d" d="M16 74 L40 56 L102 56 M40 56 L58 12"/><line class="d" x1="58" y1="12" x2="59" y2="65"/><text x="44" y="87">ℓ</text><text x="94" y="72">w</text><text x="49" y="46">h</text>')}
    </div>
    <div class="actt-reffacts">The number of degrees of arc in a circle is 360. The number of radians of arc in a circle is 2π. The sum of the measures in degrees of the angles of a triangle is 180.</div>`;

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // The public page (act-practice-test.html) sets this before loading the
  // script: same runner, guest rail, locked results.
  // Public pages set one of these before loading the script: the same
  // runner on that exam's guest rail, with locked results.
  // Which public page this is (each sets its flag before loading the script).
  const GUEST_FLAGS = { sat: 'MM_SAT_GUEST', psat: 'MM_PSAT_GUEST', preact: 'MM_PREACT_GUEST' };
  const GUEST_EXAM = Object.keys(GUEST_FLAGS).find((k) => !!window[GUEST_FLAGS[k]]) || null;
  const GUEST_PAGE = !!window.MM_ACT_GUEST || !!GUEST_EXAM;
  window.actTest = new ActTest({ guest: !!window.MM_ACT_GUEST });

  // The other exams: the same runner on /api/<exam>-test (signed-in), created
  // on first use so a page that never opens one builds nothing for it. On an
  // exam's own public page its runner is the guest one instead.
  const RUNNER_NAMES = { sat: 'satTest', psat: 'psatTest', preact: 'preactTest' };
  const OPENERS = { sat: 'Sat', psat: 'Psat', preact: 'Preact' };
  const runnerFor = (key) => {
    const name = RUNNER_NAMES[key];
    if (!window[name]) window[name] = new ActTest({ exam: key, guest: key === GUEST_EXAM });
    return window[name];
  };
  if (GUEST_EXAM) runnerFor(GUEST_EXAM);
  window.openActTest = function () { window.actTest.open(); };
  window.openActProgress = function () { window.actTest.showProgress(); };
  Object.keys(RUNNER_NAMES).forEach((key) => {
    window['open' + OPENERS[key] + 'Test'] = function () { runnerFor(key).open(); };
    window['open' + OPENERS[key] + 'Progress'] = function () { runnerFor(key).showProgress(); };
  });
  // One opener for any exam key — what the server's launchPracticeTest names.
  window.openPracticeTest = function (key) {
    if (!key || key === 'act') return window.openActTest();
    if (RUNNER_NAMES[key]) return runnerFor(key).open();
    return window.openActTest();
  };

  // Signed-in page: a guest test finished in this browser before signup is
  // claimed on load. (On the public page there is no account to claim into.)
  if (!GUEST_PAGE) {
    window.addEventListener('load', () => {
      setTimeout(async () => {
        // One results screen at a time: the others wait for the ACT's, then
        // the first exam with a guest test in this browser claims it.
        const claimedAct = await window.actTest.claimGuestTest().catch(() => false);
        if (claimedAct) return;
        for (const key of Object.keys(RUNNER_NAMES)) {
          if (!readGuest(EXAMS[key])) continue;
          const claimed = await runnerFor(key).claimGuestTest().catch(() => false);
          if (claimed) return;
        }
      }, 600);
    });
  }

  // Reachable entry points: /chat.html?acttest=1 (and ?sattest / ?psattest /
  // ?preacttest) open that exam's runner on load — the public pages send a
  // signed-in student here.
  try {
    const qs = new URLSearchParams(location.search);
    if (qs.get('acttest') === '1') {
      window.addEventListener('load', () => window.openActTest());
    } else if (!GUEST_PAGE) {
      const key = Object.keys(RUNNER_NAMES).find((k) => qs.get(k + 'test') === '1');
      if (key) window.addEventListener('load', () => runnerFor(key).open());
    }
  } catch (e) { /* noop */ }
})();
