"""Starter kits the IDE agent can drop into a project with one tool call.

The model writes the page's content and a small theme instead of inventing a whole design system each time:
fewer output tokens (faster), a solid baseline (not generic), and far fewer follow-up edits.
"""
from __future__ import annotations

from typing import Dict, Tuple

LANDING_CSS = r"""/* Lumia landing kit: layout + components. Brand colours and fonts belong in theme.css. */
*,*::before,*::after{box-sizing:border-box}
html{scroll-behavior:smooth;scroll-padding-top:84px;-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font-family:var(--font-body);font-size:clamp(1rem,.96rem + .2vw,1.125rem);line-height:1.65;-webkit-font-smoothing:antialiased}
img,svg{max-width:100%;display:block}
a{color:inherit}
h1,h2,h3,h4{font-family:var(--font-display);line-height:1.08;letter-spacing:-.02em;margin:0 0 .5em;font-weight:var(--display-weight,700)}
h1{font-size:clamp(2.6rem,1.6rem + 4.6vw,5.4rem)}
h2{font-size:clamp(2rem,1.3rem + 2.6vw,3.4rem)}
h3{font-size:clamp(1.2rem,1.05rem + .6vw,1.55rem);letter-spacing:-.01em}
p{margin:0 0 1em}
:focus-visible{outline:3px solid var(--accent);outline-offset:3px;border-radius:6px}
.container{width:min(1160px,100% - 2.5rem);margin-inline:auto}
.section{padding:clamp(4rem,9vw,8rem) 0}
.section--tint{background:var(--tint)}
.section--ink{background:var(--ink);color:var(--bg)}
.section--ink .muted,.section--ink .lead{color:color-mix(in srgb,var(--bg) 70%,transparent)}
.muted{color:var(--muted)}
.lead{font-size:clamp(1.1rem,1rem + .5vw,1.35rem);color:var(--muted);max-width:56ch}
.eyebrow{display:inline-flex;align-items:center;gap:.6rem;font-size:.78rem;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:var(--accent);margin-bottom:1.1rem}
.eyebrow::before{content:"";width:2rem;height:2px;background:currentColor}
.head{max-width:44rem;margin-bottom:clamp(2rem,5vw,4rem)}
.head--center{margin-inline:auto;text-align:center}
.head--center .eyebrow{justify-content:center}

/* buttons */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:.5rem;padding:.9rem 1.6rem;border-radius:var(--radius-pill,999px);border:2px solid var(--accent);background:var(--accent);color:var(--accent-ink);font:inherit;font-weight:700;text-decoration:none;cursor:pointer;transition:transform .2s,box-shadow .2s,background .2s}
.btn:hover{transform:translateY(-2px);box-shadow:0 10px 24px -10px var(--accent)}
.btn:active{transform:none}
.btn--ghost{background:transparent;color:inherit;border-color:currentColor}
.btn--ghost:hover{box-shadow:none;background:color-mix(in srgb,currentColor 10%,transparent)}
.btn-row{display:flex;flex-wrap:wrap;gap:.9rem;margin-top:2rem}

/* nav */
.nav{position:sticky;top:0;z-index:50;background:color-mix(in srgb,var(--bg) 82%,transparent);backdrop-filter:saturate(1.4) blur(14px);border-bottom:1px solid var(--line)}
.nav__in{display:flex;align-items:center;justify-content:space-between;height:68px;gap:1.5rem}
.nav__brand{font-family:var(--font-display);font-weight:800;font-size:1.35rem;text-decoration:none;letter-spacing:-.02em}
.nav__links{display:flex;align-items:center;gap:1.8rem;list-style:none;margin:0;padding:0}
.nav__links a{text-decoration:none;font-size:.95rem;font-weight:500;color:var(--muted);transition:color .2s}
.nav__links a:hover{color:var(--ink)}
.nav__toggle{display:none;background:none;border:0;color:inherit;font:inherit;cursor:pointer;padding:.5rem}
@media(max-width:860px){
  .nav__toggle{display:block}
  .nav__links{position:absolute;inset:68px 0 auto 0;flex-direction:column;align-items:flex-start;gap:0;padding:1rem 1.25rem 1.5rem;background:var(--bg);border-bottom:1px solid var(--line);display:none}
  .nav__links.open{display:flex}
  .nav__links li{width:100%}.nav__links a{display:block;padding:.8rem 0;font-size:1.05rem}
}

/* hero */
.hero{padding:clamp(3.5rem,8vw,7rem) 0 clamp(3rem,6vw,5rem);position:relative;overflow:hidden}
.hero__grid{display:grid;grid-template-columns:1.1fr .9fr;gap:clamp(2rem,5vw,5rem);align-items:center}
.hero__art{position:relative;aspect-ratio:1/1;border-radius:var(--radius,24px);overflow:hidden;background:var(--tint)}
.hero__art>svg{width:100%;height:100%}
.hero--center .hero__grid{grid-template-columns:1fr;text-align:center}.hero--center .lead,.hero--center .btn-row{margin-inline:auto;justify-content:center}
@media(max-width:860px){.hero__grid{grid-template-columns:1fr}.hero__art{aspect-ratio:4/3;order:-1}}

/* proof strip */
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:1px;background:var(--line);border:1px solid var(--line);border-radius:var(--radius,24px);overflow:hidden}
.stat{background:var(--bg);padding:1.6rem 1.4rem}
.stat b{display:block;font-family:var(--font-display);font-size:clamp(2rem,1.4rem + 2vw,3rem);line-height:1;letter-spacing:-.03em}
.stat span{font-size:.9rem;color:var(--muted)}

/* marquee */
.marquee{overflow:hidden;border-block:1px solid var(--line);padding:1rem 0;white-space:nowrap;font-family:var(--font-display);font-size:1.3rem}
.marquee__track{display:inline-flex;gap:3rem;animation:marquee 28s linear infinite}
.marquee__track span::after{content:"\2022";margin-left:3rem;color:var(--accent)}
@keyframes marquee{to{transform:translateX(-50%)}}

/* alternating image/text rows */
.split{display:grid;grid-template-columns:1fr 1fr;gap:clamp(2rem,6vw,6rem);align-items:center}
.split+.split{margin-top:clamp(3rem,7vw,6rem)}
.split--rev>:first-child{order:2}
.split__art{aspect-ratio:5/4;border-radius:var(--radius,24px);overflow:hidden;background:var(--tint)}
.split__art>svg{width:100%;height:100%}
@media(max-width:860px){.split{grid-template-columns:1fr}.split--rev>:first-child{order:0}}

/* bento: one big item + smaller ones (never three identical cards) */
.bento{display:grid;grid-template-columns:repeat(6,1fr);grid-auto-rows:minmax(180px,auto);gap:1rem}
.bento__item{grid-column:span 2;padding:1.6rem;border-radius:var(--radius,24px);background:var(--surface);border:1px solid var(--line);display:flex;flex-direction:column;justify-content:flex-end;gap:.4rem;position:relative;overflow:hidden;transition:transform .25s,box-shadow .25s}
.bento__item:hover{transform:translateY(-4px);box-shadow:0 18px 40px -22px var(--ink)}
.bento__item--wide{grid-column:span 4}.bento__item--tall{grid-row:span 2}
.bento__item--accent{background:var(--accent);color:var(--accent-ink);border-color:transparent}
.bento__item h3{margin:0}.bento__item p{margin:0;color:inherit;opacity:.78}
.bento__art{position:absolute;inset:0 0 auto 0;height:60%;opacity:.9}
@media(max-width:860px){.bento{grid-template-columns:1fr 1fr}.bento__item,.bento__item--wide{grid-column:span 2}.bento__item--tall{grid-row:auto}}

/* numbered steps */
.steps{counter-reset:s;display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:2rem;list-style:none;margin:0;padding:0}
.steps li{counter-increment:s;border-top:2px solid var(--ink);padding-top:1.2rem}
.steps li::before{content:counter(s,decimal-leading-zero);display:block;font-family:var(--font-display);font-size:2.4rem;color:var(--accent);line-height:1;margin-bottom:.8rem}
.steps h3{margin-bottom:.4rem}.steps p{color:var(--muted)}

/* testimonials */
.quotes{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:1.4rem}
.quote{padding:1.8rem;border-radius:var(--radius,24px);background:var(--surface);border:1px solid var(--line)}
.quote:nth-child(2){transform:translateY(1.5rem)}
.quote p{font-family:var(--font-display);font-size:1.25rem;line-height:1.4}
.quote cite{font-style:normal;font-size:.9rem;color:var(--muted)}
@media(max-width:860px){.quote:nth-child(2){transform:none}}

/* pricing */
.plans{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:1.4rem;align-items:stretch}
.plan{padding:2rem;border-radius:var(--radius,24px);border:1px solid var(--line);background:var(--surface);display:flex;flex-direction:column;gap:.6rem}
.plan--featured{background:var(--ink);color:var(--bg);border-color:var(--ink);transform:translateY(-.8rem)}
.plan__price{font-family:var(--font-display);font-size:3rem;line-height:1;letter-spacing:-.03em}
.plan ul{list-style:none;margin:1rem 0 1.5rem;padding:0;display:grid;gap:.5rem;flex:1}
.plan li::before{content:"\2713";color:var(--accent);font-weight:800;margin-right:.6rem}

/* faq */
.faq{max-width:46rem;margin-inline:auto}
.faq details{border-bottom:1px solid var(--line);padding:1.2rem 0}
.faq summary{cursor:pointer;font-weight:600;font-size:1.1rem;list-style:none;display:flex;justify-content:space-between;gap:1rem}
.faq summary::after{content:"+";font-size:1.5rem;line-height:1;color:var(--accent);transition:transform .2s}
.faq details[open] summary::after{transform:rotate(45deg)}
.faq details p{margin:.8rem 0 0;color:var(--muted)}

/* forms */
.form{display:grid;gap:1rem;max-width:34rem}
.form label{display:grid;gap:.4rem;font-weight:600;font-size:.92rem}
.form input,.form select,.form textarea{font:inherit;padding:.85rem 1rem;border-radius:12px;border:1.5px solid var(--line);background:var(--surface);color:var(--ink);transition:border-color .2s,box-shadow .2s}
.form input:focus,.form select:focus,.form textarea:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 4px color-mix(in srgb,var(--accent) 22%,transparent)}
.form textarea{min-height:8rem;resize:vertical}
.form__success{display:none;padding:1rem 1.2rem;border-radius:12px;background:color-mix(in srgb,var(--accent) 16%,transparent);font-weight:600}
.form.sent .form__success{display:block}.form.sent>:not(.form__success){display:none}

/* call to action + footer */
.cta{text-align:center;padding:clamp(3rem,7vw,6rem) 1.5rem;border-radius:calc(var(--radius,24px)*1.4);background:var(--accent);color:var(--accent-ink)}
.cta h2{max-width:20ch;margin-inline:auto}.cta .btn{background:var(--accent-ink);color:var(--accent);border-color:var(--accent-ink)}
.footer{padding:4rem 0 2.5rem;border-top:1px solid var(--line);font-size:.95rem}
.footer__grid{display:grid;grid-template-columns:1.5fr repeat(auto-fit,minmax(140px,1fr));gap:2rem}
.footer h4{font-size:.8rem;letter-spacing:.12em;text-transform:uppercase;color:var(--muted);font-family:var(--font-body)}
.footer ul{list-style:none;margin:0;padding:0;display:grid;gap:.5rem}.footer a{text-decoration:none;color:var(--muted)}.footer a:hover{color:var(--ink)}
.footer__legal{margin-top:3rem;color:var(--muted);font-size:.85rem}

/* scroll reveal: content is visible unless JavaScript is running (script.js adds .js and shows everything after 2.5s) */
.js .reveal{opacity:0;transform:translateY(22px);transition:opacity .7s cubic-bezier(.2,.7,.2,1),transform .7s cubic-bezier(.2,.7,.2,1);transition-delay:var(--d,0s)}
.js .reveal.in{opacity:1;transform:none}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}.js .reveal{opacity:1;transform:none;transition:none}.marquee__track{animation:none}.btn,.bento__item{transition:none}}
"""

LANDING_JS = r"""document.documentElement.classList.add('js');
(function () {
  var els = [].slice.call(document.querySelectorAll('.reveal'));
  function show(el) { el.classList.add('in'); }
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) { show(e.target); io.unobserve(e.target); } });
    }, { threshold: 0.12, rootMargin: '0px 0px -6% 0px' });
    els.forEach(function (el, i) { el.style.setProperty('--d', (i % 4) * 0.08 + 's'); io.observe(el); });
  }
  setTimeout(function () { els.forEach(show); }, 2500); // fail-safe: nothing may stay hidden
  var toggle = document.querySelector('.nav__toggle'), links = document.querySelector('.nav__links');
  if (toggle && links) {
    toggle.addEventListener('click', function () { var o = links.classList.toggle('open'); toggle.setAttribute('aria-expanded', o); });
    links.addEventListener('click', function (e) { if (e.target.tagName === 'A') links.classList.remove('open'); });
  }
  [].forEach.call(document.querySelectorAll('[data-count]'), function (el) {
    var end = parseFloat(el.dataset.count), dec = (el.dataset.count.split('.')[1] || '').length, t0;
    function tick(t) { t0 = t0 || t; var p = Math.min((t - t0) / 1200, 1); el.textContent = (end * (1 - Math.pow(1 - p, 3))).toFixed(dec) + (el.dataset.suffix || ''); if (p < 1) requestAnimationFrame(tick); }
    new IntersectionObserver(function (en, ob) { if (en[0].isIntersecting) { requestAnimationFrame(tick); ob.disconnect(); } }).observe(el);
  });
  [].forEach.call(document.querySelectorAll('form.form'), function (f) {
    f.addEventListener('submit', function (e) { e.preventDefault(); if (f.checkValidity()) f.classList.add('sent'); else f.reportValidity(); });
  });
})();
"""

LANDING_THEME = """/* Brand tokens: edit these to give the page its own identity. */
:root{
  --bg:#faf7f2; --surface:#ffffff; --tint:#f0e9de; --ink:#1d1712; --muted:#6b5f53; --line:#e4dccf;
  --accent:#b5532a; --accent-ink:#ffffff;
  --font-display:'Fraunces',Georgia,serif; --font-body:'Inter',system-ui,sans-serif; --display-weight:700;
  --radius:24px;
}
"""

LANDING_GUIDE = (
    "Files written: styles.css (the kit, do not edit unless needed), script.js (nav, scroll reveal with fail-safe, counters, form success), "
    "theme.css (already written from the brand tokens you passed: do NOT rewrite it, change a value in it only if needed). Now write index.html only: in <head> add a Google Fonts <link> for the two fonts "
    "you named, then <link rel=stylesheet href=styles.css><link rel=stylesheet href=theme.css>, and <script src=script.js defer> before </body>. "
    "Classes: .container .section(--tint|--ink) .head(--center) .eyebrow .lead .muted .btn(--ghost) .btn-row | "
    ".nav>.container.nav__in>(.nav__brand, button.nav__toggle, ul.nav__links) | .hero>.container.hero__grid>(div, .hero__art holding an inline <svg>); .hero--center | "
    ".stats>.stat>(b[data-count][data-suffix], span) | .marquee>.marquee__track>span*N (repeat the list twice) | .split(--rev)>(div, .split__art holding <svg>) | "
    ".bento>.bento__item(--wide|--tall|--accent) with optional .bento__art <svg> | ol.steps>li>(h3,p) | .quotes>.quote>(p,cite) | .plans>.plan(--featured)>(h3,.plan__price,ul,.btn) | "
    ".faq>details>(summary,p) | form.form>(label>input, .btn, .form__success) | .cta | .footer>.container>(.footer__grid, .footer__legal). "
    "Add .reveal to blocks that should fade in. Vary the layout between sections; draw the hero and split art as inline SVG tied to the subject (shapes, patterns, objects), "
    "not stock icons. Put page-specific CSS in a short <style> only if the kit lacks something."
)

DECK_CSS = r"""/* Lumia deck kit: 1280x720 stage scaled to the window. Brand tokens live in theme.css. */
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;height:100%;background:#0b0b0d;overflow:hidden;font-family:var(--font-body)}
.stage{position:fixed;left:50%;top:50%;width:1280px;height:720px;transform-origin:center;transform:translate(-50%,-50%) scale(var(--s,1))}
.slide{position:absolute;inset:0;padding:72px 96px;background:var(--bg);color:var(--ink);display:flex;flex-direction:column;justify-content:center;gap:24px;opacity:0;visibility:hidden;transition:opacity .35s,transform .35s;transform:translateX(24px);overflow:hidden}
.slide.on{opacity:1;visibility:visible;transform:none}
.slide.past{transform:translateX(-24px)}
h1,h2,h3{font-family:var(--font-display);margin:0;line-height:1.05;letter-spacing:-.02em;font-weight:var(--display-weight,700)}
h1{font-size:92px}h2{font-size:58px}h3{font-size:32px}
p,li{font-size:28px;line-height:1.4;margin:0}
.muted{color:var(--muted)}.accent{color:var(--accent)}
.eyebrow{font-size:18px;font-weight:700;letter-spacing:.2em;text-transform:uppercase;color:var(--accent)}
.slide--title{justify-content:flex-end;padding-bottom:110px}
.slide--section{background:var(--ink);color:var(--bg);justify-content:center}.slide--section h2{font-size:84px}
.slide--accent{background:var(--accent);color:var(--accent-ink)}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:64px;align-items:center}
.cols--3{grid-template-columns:repeat(3,1fr);gap:40px}
.bullets{list-style:none;padding:0;margin:0;display:grid;gap:18px}
.bullets li{padding-left:34px;position:relative}.bullets li::before{content:"";position:absolute;left:0;top:.6em;width:14px;height:14px;border-radius:50%;background:var(--accent)}
.big{font-family:var(--font-display);font-size:150px;line-height:.95;letter-spacing:-.04em;color:var(--accent)}
.stat p{font-size:22px;color:var(--muted)}
.card{background:var(--surface);border:1px solid var(--line);border-radius:20px;padding:32px;display:grid;gap:10px}
.quote{font-family:var(--font-display);font-size:50px;line-height:1.2}
.bars{display:grid;gap:14px}.bar{display:grid;grid-template-columns:160px 1fr 70px;align-items:center;gap:16px;font-size:22px}
.bar i{display:block;height:26px;border-radius:13px;background:var(--accent);width:var(--w,50%)}
.art{width:100%;height:100%;min-height:420px;border-radius:24px;background:var(--tint);overflow:hidden}.art svg{width:100%;height:100%}
.hud{position:fixed;left:0;right:0;bottom:0;height:5px;background:rgba(255,255,255,.12);z-index:5}
.hud i{display:block;height:100%;width:0;background:var(--accent);transition:width .3s}
.count{position:fixed;right:18px;bottom:14px;color:#fff;opacity:.55;font:600 13px var(--font-body);z-index:5}
@media print{@page{size:1280px 720px;margin:0}html,body{overflow:visible;height:auto;background:none}.stage{position:static;transform:none;width:1280px;height:auto}
.slide{position:relative;opacity:1;visibility:visible;transform:none;height:720px;page-break-after:always;break-after:page}.hud,.count{display:none}}
"""

DECK_JS = r"""(function () {
  var stage = document.querySelector('.stage'), slides = [].slice.call(document.querySelectorAll('.slide')), cur = 0;
  var bar = document.querySelector('.hud i'), count = document.querySelector('.count');
  function fit() { stage.style.setProperty('--s', Math.min(innerWidth / 1280, innerHeight / 720)); }
  function go(n) {
    cur = Math.max(0, Math.min(slides.length - 1, n));
    slides.forEach(function (s, i) { s.classList.toggle('on', i === cur); s.classList.toggle('past', i < cur); });
    if (bar) bar.style.width = ((cur + 1) / slides.length * 100) + '%';
    if (count) count.textContent = (cur + 1) + ' / ' + slides.length;
    history.replaceState(null, '', '#' + (cur + 1));
  }
  addEventListener('resize', fit); fit();
  addEventListener('keydown', function (e) {
    if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'].indexOf(e.key) > -1) { e.preventDefault(); go(cur + 1); }
    else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].indexOf(e.key) > -1) { e.preventDefault(); go(cur - 1); }
    else if (e.key === 'Home') go(0); else if (e.key === 'End') go(slides.length - 1);
    else if (e.key === 'f') { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen(); }
  });
  document.addEventListener('click', function (e) { go(e.clientX > innerWidth / 3 ? cur + 1 : cur - 1); });
  var tx; addEventListener('touchstart', function (e) { tx = e.touches[0].clientX; });
  addEventListener('touchend', function (e) { var d = e.changedTouches[0].clientX - tx; if (Math.abs(d) > 40) go(cur + (d < 0 ? 1 : -1)); });
  go(parseInt(location.hash.slice(1), 10) - 1 || 0);
})();
"""

DECK_THEME = """/* Brand tokens: edit these to give the deck its own identity. */
:root{
  --bg:#0f1115; --surface:#181b22; --tint:#1f232c; --ink:#f4f1ea; --muted:#9aa0ac; --line:#2a2f3a;
  --accent:#ffb454; --accent-ink:#121212;
  --font-display:'Space Grotesk',system-ui,sans-serif; --font-body:'Inter',system-ui,sans-serif; --display-weight:700;
}
"""

DECK_GUIDE = (
    "Files written: deck.css, deck.js (scaling, keyboard/click/swipe, progress bar, counter, print-to-PDF), theme.css (already written from your brand tokens: do NOT rewrite it). "
    "Now write index.html: Google Fonts <link> for your two fonts, <link rel=stylesheet href=deck.css><link rel=stylesheet href=theme.css>; "
    "<body><div class=stage> one <section class=slide> per slide </div><div class=hud><i></i></div><div class=count></div><script src=deck.js></script></body>. "
    "Slide types: .slide--title (eyebrow, h1, p) | .slide--section (big h2) | default content slide (h2 + .cols with .bullets and a .art holding an inline <svg>) | "
    ".cols--3 of .card | .stat blocks with .big number + p | .quote | .bars>.bar (label, <i style=--w:72%>, value) for charts | .slide--accent for the ask. "
    "One idea per slide, under 30 words, 8-10 slides: problem, insight, solution, product, traction/proof, market, model, team, ask. Charts are CSS bars or inline SVG."
)

THEME_KEYS = {"bg": "--bg", "surface": "--surface", "tint": "--tint", "ink": "--ink", "muted": "--muted", "line": "--line",
              "accent": "--accent", "accent_ink": "--accent-ink", "radius": "--radius"}
FONT_KEYS = {"display_font": "--font-display", "body_font": "--font-body"}


def build_theme(kind: str, theme: dict | None) -> str:
    """theme.css from the model's few brand choices, over the kit's defaults. Unknown keys are ignored; values are sanitised."""
    import re
    base = LANDING_THEME if kind == "landing" else DECK_THEME
    for key, var in {**THEME_KEYS, **FONT_KEYS}.items():
        raw = str((theme or {}).get(key, "")).strip()
        if not raw or not re.fullmatch(r"[#A-Za-z0-9 ().,%'-]{1,60}", raw):
            continue
        if key in FONT_KEYS:
            name = raw.strip("'")
            raw = f"'{name}',{'Georgia,serif' if key == 'display_font' and kind == 'landing' else 'system-ui,sans-serif'}"
        base = re.sub(rf"({re.escape(var)}:)[^;]+;", lambda m: f"{m.group(1)}{raw};", base, count=1)
    return base


# kind -> (files, guide)
KITS: Dict[str, Tuple[Dict[str, str], str]] = {
    "landing": ({"styles.css": LANDING_CSS, "script.js": LANDING_JS, "theme.css": LANDING_THEME}, LANDING_GUIDE),
    "deck": ({"deck.css": DECK_CSS, "deck.js": DECK_JS, "theme.css": DECK_THEME}, DECK_GUIDE),
}
