/* Keepwatch companion kit (r4). Vanilla, no dependencies. API and hooks: NOTES.md.
   const c = KWCompanion.mount(el, { character: 'keep' | 'hoot' | 'halo', size: 40, mood: 'idle', tone: 'light' });
   c.mood · c.react · c.progress · c.lookAt · c.attend · c.character · c.celebrate · c.destroy
   KWCompanion.svg(character, { mood, size, tone, mono, color, bg }) -> static SVG string (logos, favicons) */
(function (global) {
  'use strict';
  const VERSION = '1.0';
  const CHARS = ['keep', 'hoot', 'halo'];
  const MOODS = ['idle', 'thinking', 'scanning', 'backing-up', 'needs-you', 'alert', 'all-clear', 'proud', 'sleepy',
    'curious', 'concerned', 'asking', 'wink'];

  /* ---------- palette (Glance) ---------- */
  const EYE = { white: '#FFFFFF', violet: '#CFC2FB', sky: '#C3D3FB', amber: '#F4C47A', warm: '#F6D7AE', brick: '#F29386', sage: '#A9DDB8', dim: '#B4B6C6' };
  const LIGHT = { sage: '#5C926D', violet: '#8C70E6', sky: '#6C8EE6', amber: '#D39947', brick: '#C4584B', dim: '#B9BBC5' };
  const TONE = {
    light: { top: '#EAE9F1', bot: '#C3C1D1', shade: '#AEACC0', face: '#232631', acc: '#E0BF92', ring: '#B3B1C5', track: '#E4E3EC', sh: 'rgba(35,38,49,.16)' },
    dark: { top: '#F3F2F8', bot: '#BDBBCC', shade: '#A9A7BA', face: '#191B23', acc: '#D8B582', ring: '#8E91A4', track: '#4A4D5C', sh: 'rgba(0,0,0,.42)' },
  };

  /* ---------- moods: eye shape (w/h scale, top/bot lid 0..1, ta worried slant deg, shut arc), gaze, colours ---------- */
  const E0 = { w: 1, h: 1, top: 0, ta: 0, bot: 0, shut: 0 };
  const eye = (o) => Object.assign({}, E0, o);
  const both = (o) => ({ L: eye(o), R: eye(o) });
  const MOOD = {
    idle: { eyes: both({}), eye: 'white', light: 'sage', ring: 'idle' },
    thinking: { eyes: both({ w: .94, h: .9, top: .16 }), gaze: 'think', eye: 'violet', light: 'violet', fx: 'pulse', ring: 'spin' },
    scanning: { eyes: both({ w: 1.02, h: .86, top: .2, bot: .08 }), gaze: 'sweep', eye: 'sky', light: 'sky', fx: 'blink', ring: 'radar' },
    'backing-up': { eyes: both({ top: .22, bot: .1 }), gaze: [0, .6], eye: 'sky', light: 'sky', fx: 'pulse', ring: 'progress' },
    'needs-you': { eyes: both({ w: 1.06, h: 1.06 }), eye: 'amber', light: 'amber', fx: 'pulse', ring: 'solid', userBias: .45 },
    alert: { eyes: both({ w: 1.12, h: 1.24 }), gaze: 'lock', eye: 'brick', light: 'brick', fx: 'fast', ring: 'alert', enter: 'jolt' },
    'all-clear': { eyes: both({ bot: .46 }), gaze: 'user', eye: 'sage', light: 'sage', ring: 'idle', enter: 'nod' },
    proud: { eyes: both({ bot: .6, h: 1.04 }), gaze: [0, -.7], eye: 'sage', light: 'sage', ring: 'idle', enter: 'hop' },
    sleepy: { eyes: both({ top: .6, h: .94 }), gaze: [.12, .75], eye: 'dim', light: 'dim', fx: 'slow', ring: 'dim' },
    curious: { eyes: { L: eye({ w: 1.12, h: 1.18 }), R: eye({ w: .92, h: .8, top: .14 }) }, eye: 'white', light: 'sky', ring: 'idle', enter: 'bob' },
    concerned: { eyes: both({ w: .95, h: .92, top: .24, ta: 17 }), gaze: [0, .45], eye: 'warm', light: 'amber', ring: 'solid' },
    asking: { eyes: both({ w: 1.05, h: 1.1, bot: .08 }), gaze: 'lock', eye: 'amber', light: 'amber', fx: 'slow', ring: 'dash', enter: 'bob' },
    wink: { eyes: { L: eye({ bot: .34 }), R: eye({ shut: 1 }) }, gaze: 'user', eye: 'white', light: 'sage', ring: 'idle', enter: 'bob' },
  };

  /* ---------- skins: one 64-unit drawing each; eyes, face and lights shared by the engine ---------- */
  const SKINS = {
    keep: {
      label: 'Keep', origin: [32, 58], eyes: { L: [26, 35.5], R: [38, 35.5] }, ew: 6.6, eh: 10, range: [3.1, 2.3], par: [.3, .24],
      lean: 2, xsEye: 1.3, light: [32, 6.6, 3.5], shadow: [32, 60.6, 18, 2.6], icon: { s: .78, dy: 2.5 },
      face: '<rect x="17.5" y="26.5" width="29" height="18" rx="9"/>',
      body: (P) => `<rect x="13" y="10" width="10" height="14" rx="3" fill="${P.body}"/>
        <rect x="27" y="8.4" width="10" height="15" rx="3" fill="${P.body}"/>
        <rect x="41" y="10" width="10" height="14" rx="3" fill="${P.body}"/>
        <path d="M19 15H45A6 6 0 0 1 51 21V43A15 15 0 0 1 36 58H28A15 15 0 0 1 13 43V21A6 6 0 0 1 19 15Z" fill="${P.body}"/>
        <rect x="12" y="16.2" width="40" height="5" rx="2.5" fill="${P.body}"/>`,
      back: (P) => `<g class="kw-beam" opacity="0"><path d="M32 6.6L23.5 -9Q32 -12.5 40.5 -9Z" style="fill:${P.light}" opacity=".24"/></g>`,
    },
    hoot: {
      label: 'Hoot', origin: [32, 60], eyes: { L: [24.6, 33.4], R: [39.4, 33.4] }, ew: 10.4, eh: 10.4, range: [2.3, 1.9], par: [.34, .26],
      lean: 3, xsEye: 1.08, light: [32, 51.6, 2.4], shadow: [32, 61, 16, 2.4], icon: { s: .8, dy: 1 },
      face: '<circle cx="24.6" cy="33.4" r="10.2"/><circle cx="39.4" cy="33.4" r="10.2"/>',
      back: (P) => `<g class="kw-tuft kw-tuft-L"><path d="M15.5 25C12.4 19.4 10.4 12.6 10.2 5.8C13.6 7.4 17 9.6 19.6 11.4L21 9.6C22.8 11.6 24.6 13.8 26 16.2Z" fill="${P.shade}"/></g>
        <g class="kw-tuft kw-tuft-R"><path d="M48.5 25C51.6 19.4 53.6 12.6 53.8 5.8C50.4 7.4 47 9.6 44.4 11.4L43 9.6C41.2 11.6 39.4 13.8 38 16.2Z" fill="${P.shade}"/></g>`,
      body: (P) => `<path d="M32 12C45.5 12 53 25 53 39.5C53 52.5 44 60 32 60C20 60 11 52.5 11 39.5C11 25 18.5 12 32 12Z" fill="${P.body}"/>
        <ellipse class="kw-fine" cx="32" cy="51" rx="12.5" ry="7.2" fill="#FFFFFF" opacity="${P.mono ? 0 : .5}"/>
        <ellipse class="kw-fine" cx="26.6" cy="59.7" rx="3.4" ry="1.7" fill="${P.acc}"/><ellipse class="kw-fine" cx="37.4" cy="59.7" rx="3.4" ry="1.7" fill="${P.acc}"/>`,
      faceFront: (P) => `<path class="kw-fine" d="M29.2 41.4Q32 40.4 34.8 41.4L32.7 45.4Q32 46.5 31.3 45.4Z" fill="${P.acc}"/>`,
    },
    halo: {
      label: 'Halo', origin: [32, 50], eyes: { L: [25.8, 31], R: [38.2, 31] }, ew: 7, eh: 8.6, range: [3, 2], par: [.55, .4],
      lean: 2.6, xsEye: 1.32, light: null, shadow: [32, 56, 11, 1.8], icon: { s: .8, dy: 0 }, ring: [32, 33, 28.5, 7.6, -12],
      face: '<rect x="16.5" y="23.5" width="31" height="15" rx="7.5"/>',
      body: (P) => `<circle cx="32" cy="30.5" r="19.5" fill="${P.body}"/>`,
    },
  };

  /* ---------- helpers ---------- */
  const mq = global.matchMedia ? global.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  const rm = () => mq.matches || document.documentElement.classList.contains('rm');
  const now = () => performance.now();
  const rand = (a, b) => a + Math.random() * (b - a);
  const f2 = (n) => (Math.round(n * 100) / 100).toString();
  let uid = 0;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  /* eye geometry, shared by the live loop and the static renderer */
  function eyeGeo(sk, s, p, gx, gy, blink, xTop, xBot, small) {
    const [ex, ey] = sk.eyes[s];
    const k = small ? sk.xsEye : 1;
    const W = sk.ew * p.w * k, H0 = sk.eh * p.h * k;
    const H = Math.max(.5, H0 * (1 - .8 * blink));
    const cx = ex + gx, cy = ey + gy, x = cx - W / 2, y = cy - H / 2;
    const r = Math.min(W, H) / 2;
    const edge = y + clamp(p.top + xTop + .2 * blink, 0, 1) * H;
    const rot = (s === 'L' ? -1 : 1) * p.ta;
    const ry = H0 * .62, botY = y + H - clamp(p.bot + xBot, 0, 1) * H;
    const aw = W * .62, sw = Math.max(1.6, W * (small ? .42 : .34));
    return {
      pill: { x: f2(x), y: f2(y), width: f2(W), height: f2(H), rx: f2(r), opacity: f2(1 - p.shut) },
      ec: { x: f2(x - .5), y: f2(y - .5), width: f2(W + 1), height: f2(H + 1), rx: f2(r + .5) },
      lt: { x: f2(cx - W - 3), y: f2(edge - H0 * 2 - 3), width: f2(W * 2 + 6), height: f2(H0 * 2 + 3), transform: `rotate(${f2(rot)} ${f2(cx)} ${f2(edge)})` },
      lb: { cx: f2(cx), cy: f2(botY + ry), rx: f2(W * .98), ry: f2(ry) },
      arc: { d: `M${f2(cx - aw)} ${f2(cy + H0 * .12)}Q${f2(cx)} ${f2(cy - H0 * .55)} ${f2(cx + aw)} ${f2(cy + H0 * .12)}`, opacity: f2(p.shut), 'stroke-width': f2(sw) },
    };
  }
  const attrs = (o) => Object.entries(o).map(([k, v]) => `${k}="${v}"`).join(' ');

  /* ---------- the drawing (one builder for live and static) ---------- */
  function draw(name, P, id, g) {
    const sk = SKINS[name];
    const [ox, oy] = sk.origin;
    const org = `style="transform-origin:${ox}px ${oy}px"`;
    const eyeMk = (s) => {
      const e = g.eyes[s];
      return `<clipPath id="${id}-e${s}"><rect class="kw-ec" ${attrs(e.ec)}/></clipPath>
        <g class="kw-eye" data-s="${s}"><rect class="kw-pill" ${attrs(e.pill)} style="fill:${P.eye}"/>
        <g clip-path="url(#${id}-e${s})"><rect class="kw-lt" ${attrs(e.lt)} style="fill:${P.lid}"/><ellipse class="kw-lb" ${attrs(e.lb)} style="fill:${P.lid}"/></g>
        <path class="kw-arc" ${attrs(e.arc)} fill="none" stroke-linecap="round" style="stroke:${P.eye}"/></g>`;
    };
    const face = `<g class="kw-face" transform="translate(${f2(g.par[0])} ${f2(g.par[1])})">
      <g style="fill:${P.face}">${sk.face}</g>
      <clipPath id="${id}-fc">${sk.face}</clipPath>
      <g clip-path="url(#${id}-fc)">${eyeMk('L')}${eyeMk('R')}</g>
      ${sk.faceFront ? sk.faceFront(P) : ''}</g>`;
    let back = sk.back ? sk.back(P) : '', front = '';
    if (sk.light) {
      const [lx, ly, lr] = sk.light;
      const pr = lr + 2.4;
      front += `<circle class="kw-light" cx="${lx}" cy="${ly}" r="${lr}" style="fill:${P.light}"/>
        <circle class="kw-prog kw-fine" cx="${lx}" cy="${ly}" r="${pr}" pathLength="100" fill="none" stroke-width="1.7" stroke-linecap="round"
          transform="rotate(-90 ${lx} ${ly})" style="stroke:${P.light}" stroke-dasharray="${g.prog == null ? '0 100' : `${f2(g.prog * 100)} 100`}" opacity="${g.prog == null ? 0 : 1}"/>`;
    }
    if (sk.ring) {
      const [cx, cy, rx, ry, rot] = sk.ring;
      const sw = g.small ? 3.2 : 2.3;
      const ring = (cls) => `<ellipse class="kw-track ${cls}" cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" pathLength="100" fill="none" stroke-width="${sw}" style="stroke:${P.track}" opacity="${g.track ? .9 : 0}"/>
        <ellipse class="kw-ring ${cls}" cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" pathLength="100" fill="none" stroke-width="${sw}" stroke-linecap="round" style="stroke:${P.ring}" ${g.dash ? `stroke-dasharray="${g.dash}"` : ''}/>`;
      back += `<g transform="rotate(${rot} ${cx} ${cy})">${ring('kw-rb')}<circle class="kw-sat kw-sat-b kw-fine" r="2" cx="${cx - rx}" cy="${cy}" opacity="0" style="fill:${P.ring}"/></g>`;
      front += `<clipPath id="${id}-rc"><rect x="-20" y="${cy}" width="104" height="30"/></clipPath>
        <g transform="rotate(${rot} ${cx} ${cy})"><g clip-path="url(#${id}-rc)">${ring('kw-rf')}</g><circle class="kw-sat kw-sat-f kw-fine" r="2" cx="${cx + rx}" cy="${cy}" opacity="0" style="fill:${P.ring}"/></g>`;
    }
    const [sx, sy, srx, sry] = sk.shadow;
    return `${g.shadow ? `<ellipse class="kw-shadow" cx="${sx}" cy="${sy}" rx="${srx}" ry="${sry}" style="fill:${P.sh}"/>` : ''}
      <g class="kw-pose" ${org}><g class="kw-loop" ${org}><g class="kw-pulse" ${org}><g class="kw-float" ${org}>
      <g class="kw-lean" transform="rotate(0 ${ox} ${oy})">${back}${sk.body(P)}${face}${front}<g class="kw-fx"></g></g>
      </g></g></g></g>`;
  }
  const grad = (id, T) => `<linearGradient id="${id}-g" gradientUnits="userSpaceOnUse" x1="0" y1="6" x2="0" y2="60"><stop offset="0" stop-color="${T.top}"/><stop offset="1" stop-color="${T.bot}"/></linearGradient>`;

  function staticGeo(name, mood, opt) {
    const sk = SKINS[name], m = MOOD[mood];
    const gz = Array.isArray(m.gaze) ? m.gaze : m.gaze === 'think' ? [-.7, -.9] : [0, .15];
    const gx = gz[0] * sk.range[0], gy = gz[1] * sk.range[1];
    return {
      small: opt.small, shadow: !!opt.shadow, prog: opt.progress == null ? null : clamp(+opt.progress, 0, 1),
      par: [gx * sk.par[0], gy * sk.par[1]],
      eyes: { L: eyeGeo(sk, 'L', m.eyes.L, gx, gy, 0, 0, 0, opt.small), R: eyeGeo(sk, 'R', m.eyes.R, gx, gy, 0, 0, 0, opt.small) },
      track: opt.progress != null, dash: opt.progress != null ? `${f2(clamp(+opt.progress, 0, 1) * 100)} 100` : null,
    };
  }

  /* KWCompanion.svg: static, self-contained SVG string (no CSS needed) */
  function svg(name, opt) {
    opt = Object.assign({ mood: 'idle', size: 64, tone: 'light' }, opt || {});
    if (!SKINS[name]) name = 'keep';
    const mood = MOOD[opt.mood] ? opt.mood : 'idle';
    const m = MOOD[mood], T = TONE[opt.tone === 'dark' ? 'dark' : 'light'];
    const id = `kws${++uid}`;
    const small = opt.small != null ? !!opt.small : opt.size <= 24;
    const g = staticGeo(name, mood, Object.assign({}, opt, { small }));
    let inner, defs = '';
    if (opt.mono) {
      // one colour: silhouette with the face cut out and the eyes left solid inside it
      const col = opt.color || '#232631', sk = SKINS[name];
      const MP = { mono: true, body: col, shade: col, acc: '#000', face: '#000', lid: '#000', eye: '#fff', light: col, ring: col, track: 'none', sh: 'none' };
      const BP = Object.assign({}, MP, { acc: col });
      let gap = '';
      if (sk.ring) {
        const [cx, cy, rx, ry, rot] = sk.ring;
        gap = `<g transform="rotate(${rot} ${cx} ${cy})"><clipPath id="${id}-gc"><rect x="-20" y="${cy}" width="104" height="30"/></clipPath>
          <ellipse clip-path="url(#${id}-gc)" cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="none" stroke="#000" stroke-width="${small ? 6.4 : 5.4}"/></g>`;
      }
      defs = `<mask id="${id}-mask" maskUnits="userSpaceOnUse" x="-30" y="-30" width="124" height="124"><rect x="-30" y="-30" width="124" height="124" fill="#fff"/>${onlyFace(draw(name, MP, `${id}m`, g))}${gap}</mask>`;
      const beacon = name === 'keep' ? `<circle cx="${sk.light[0]}" cy="${sk.light[1]}" r="${sk.light[2]}"/>` : '';
      inner = `<g mask="url(#${id}-mask)" fill="${col}">${name === 'hoot' ? sk.back(BP) : ''}${sk.body(BP)}${beacon}</g>${monoRing(name, col, small)}`;
    } else {
      const P = Object.assign({}, T, { body: `url(#${id}-g)`, lid: T.face, eye: EYE[m.eye], light: LIGHT[m.light], ring: ringColour(m, T, g.prog), track: T.track, sh: T.sh });
      defs = grad(id, T);
      inner = draw(name, P, id, g);
    }
    let body = inner;
    const vb = '0 0 64 64';
    if (opt.bg) {
      const bgc = opt.bg === 'ink' ? '#232631' : opt.bg === 'pearl' ? '#F4F3F7' : opt.bg === 'white' ? '#FFFFFF' : opt.bg;
      const fit = opt.fit || SKINS[name].icon.s, dy = SKINS[name].icon.dy;
      body = `<rect width="64" height="64" rx="${opt.radius != null ? opt.radius : 15}" fill="${bgc}"/><g transform="translate(${f2(32 - 32 * fit)} ${f2(32 - 32 * fit + dy * fit)}) scale(${fit})">${inner}</g>`;
    }
    const sz = opt.size;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" width="${sz}" height="${sz}" role="img" aria-label="Keepwatch ${SKINS[name].label}"${opt.bg ? '' : ' overflow="visible"'}><defs>${defs}</defs>${body}</svg>`;
  }
  // in the mono mask only the face area matters: keep face + eyes + (hoot beak) from the drawing
  function onlyFace(markup) {
    const i = markup.indexOf('<g class="kw-face"');
    if (i < 0) return '';
    let depth = 0, j = i;
    const re = /<\/?g\b[^>]*>/g; re.lastIndex = i;
    let mt;
    while ((mt = re.exec(markup))) { if (mt[0][1] === '/') depth--; else if (!mt[0].endsWith('/>')) depth++; if (depth === 0) { j = re.lastIndex; break; } }
    return markup.slice(i, j);
  }
  function monoRing(name, col, small) {
    const sk = SKINS[name];
    if (!sk.ring) return '';
    const [cx, cy, rx, ry, rot] = sk.ring;
    return `<ellipse transform="rotate(${rot} ${cx} ${cy})" cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="none" stroke="${col}" stroke-width="${small ? 3.4 : 2.6}"/>`;
  }
  function ringColour(m, T, prog) {
    if (prog != null) return prog >= 1 ? LIGHT.sage : LIGHT.sky;
    if (m.ring === 'idle' && m.light === 'sage' && m.eye === 'white') return T.ring;
    if (m.ring === 'dim') return T.ring;
    return LIGHT[m.light];
  }

  /* ---------- live engine: one rAF loop for every mounted companion ---------- */
  const inst = new Set();
  const ptr = { x: 0, y: 0, t: -1e9 };
  let raf = 0, last = 0, io = null, wired = false;

  function wire() {
    if (wired) return; wired = true;
    addEventListener('pointermove', (e) => { if (e.pointerType !== 'touch') { ptr.x = e.clientX; ptr.y = e.clientY; ptr.t = now(); } }, { passive: true });
    document.addEventListener('pointerleave', () => { ptr.t = -1e9; });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { cancelAnimationFrame(raf); raf = 0; } else kick();
    });
    if ('IntersectionObserver' in global) {
      io = new IntersectionObserver((ents) => ents.forEach((en) => { const c = en.target._kwc; if (c) c.visible = en.isIntersecting; }), { rootMargin: '60px' });
    }
  }
  function kick() { if (!raf && inst.size && !document.hidden) { last = now(); raf = requestAnimationFrame(loop); } }
  function loop(t) {
    const dt = Math.min(.064, Math.max(0, (t - last) / 1000)); last = t;
    for (const c of inst) if (c.visible) { try { c.step(t, dt); } catch (e) { console.error(e); } }
    raf = inst.size && !document.hidden ? requestAnimationFrame(loop) : 0;
  }

  const PULSES = ['nod', 'hop', 'jolt', 'bob', 'squash', 'pop'];

  function mount(el, opts) {
    if (!el || el.nodeType !== 1) throw new Error('KWCompanion.mount needs an element');
    if (el._kw) el._kw.destroy();
    opts = opts || {};
    wire();
    const size = Math.max(14, +opts.size || 40);
    const small = size <= 24;
    const c = {
      el, size, small, visible: true, char: SKINS[opts.character] ? opts.character : 'keep', tone: opts.tone === 'dark' ? 'dark' : 'light',
      base: 'idle', flash: null, moodAt: now(), cur: { L: eye({}), R: eye({}) }, gx: 0, gy: 0, lean: 0,
      attending: false, glance: null, wander: null, focusEl: null, micro: [0, 0], microAt: 0,
      blinkAt: -1e9, blinkDur: 150, nextBlink: now() + rand(900, 3800), prog: null, progShown: 0,
      tuft: { L: 0, R: 0, vL: 0, vR: 0, next: now() + rand(3000, 7000) }, sat: rand(0, 6.28), timers: {}, refs: null,
    };
    const shown = () => c.flash || c.base;
    const added = ['kw', `kw-tone-${c.tone}`].concat(small ? ['kw-xs'] : []);
    el.classList.add(...added);
    el.style.setProperty('--kw-s', `${size}px`);

    function applyVars() {
      const m = MOOD[shown()], T = TONE[c.tone];
      el.dataset.mood = shown();
      el.dataset.fx = m.fx || '';
      el.style.setProperty('--kw-eye', EYE[m.eye]);
      el.style.setProperty('--kw-light', LIGHT[m.light]);
      el.style.setProperty('--kw-ring', ringColour(m, T, c.prog));
    }
    function render() {
      const id = `kw${++uid}`;
      const T = TONE[c.tone];
      el.classList.remove('kw-tone-light', 'kw-tone-dark'); el.classList.add(`kw-tone-${c.tone}`);
      el.dataset.char = c.char;
      const g = staticGeo(c.char, 'idle', { small, shadow: true });
      const P = { body: `url(#${id}-g)`, shade: T.shade, acc: T.acc, face: T.face, lid: T.face, eye: 'var(--kw-eye)', light: 'var(--kw-light)', ring: 'var(--kw-ring)', track: T.track, sh: T.sh };
      el.innerHTML = `<svg class="kw-svg" viewBox="0 0 64 64" aria-hidden="true" focusable="false"><defs>${grad(id, T)}</defs>${draw(c.char, P, id, g)}</svg>`;
      const q = (s) => el.querySelector(s);
      const qa = (s) => [...el.querySelectorAll(s)];
      const r = { face: q('.kw-face'), lean: q('.kw-lean'), fx: q('.kw-fx'), beam: q('.kw-beam'), prog: q('.kw-prog'),
        tL: q('.kw-tuft-L'), tR: q('.kw-tuft-R'), rings: qa('.kw-ring'), tracks: qa('.kw-track'), satB: q('.kw-sat-b'), satF: q('.kw-sat-f'), eyes: {} };
      ['L', 'R'].forEach((s) => {
        const e = q(`.kw-eye[data-s="${s}"]`);
        r.eyes[s] = { pill: e.querySelector('.kw-pill'), ec: q(`#${id}-e${s} rect`), lt: e.querySelector('.kw-lt'), lb: e.querySelector('.kw-lb'), arc: e.querySelector('.kw-arc') };
      });
      c.refs = r;
      applyVars();
    }

    /* gaze */
    const sk = () => SKINS[c.char];
    const center = () => { const b = el.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height * .48]; };
    const toOff = (x, y) => {
      const [cx, cy] = center();
      const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy) || 1, f = Math.min(1, d / 240);
      const [rx, ry] = sk().range;
      return [(dx / d) * rx * f, (dy / d) * ry * f];
    };
    const userOff = (t) => {
      const [rx, ry] = sk().range;
      if (!rm() && t > c.microAt) { c.micro = [rand(-.1, .1), rand(-.08, .08)]; c.microAt = t + rand(700, 1600); }
      return rm() ? [0, ry * .2] : [rx * c.micro[0], ry * (.2 + c.micro[1])];
    };
    const scope = () => el.closest('[data-kw-scope]') || document.documentElement;
    function looks() {
      const out = [], vw = innerWidth, vh = innerHeight;
      scope().querySelectorAll('[data-kw-look]').forEach((n) => {
        if (el.contains(n)) return;
        const b = n.getBoundingClientRect();
        if (!b.width || b.bottom < 0 || b.top > vh || b.right < 0 || b.left > vw) return;
        out.push([n, Math.max(.1, parseFloat(n.getAttribute('data-kw-look')) || 1)]);
      });
      return out;
    }
    const nodeOff = (n, fx, fy) => { const b = n.getBoundingClientRect(); return toOff(b.left + b.width * (fx == null ? .5 : fx), b.top + b.height * (fy == null ? .5 : fy)); };
    function lockTarget() {
      if (c.focusEl && c.focusEl.isConnected) return c.focusEl;
      const l = looks(); if (!l.length) return null;
      return l.sort((a, b) => b[1] - a[1])[0][0];
    }
    function pickWander(t, m) {
      const roll = Math.random(), userP = m.userBias != null ? m.userBias : .15;
      let w;
      if (roll < userP) w = { user: true };
      else {
        const l = looks();
        if (l.length && Math.random() < .72) {
          let k = Math.random() * l.reduce((a, x) => a + x[1], 0);
          const hit = l.find((x) => (k -= x[1]) <= 0) || l[l.length - 1];
          w = { node: hit[0], fx: rand(.3, .7), fy: rand(.35, .65) };
        } else w = { x: rand(40, innerWidth - 40), y: rand(40, innerHeight - 40) };
      }
      w.next = t + rand(3500, 7500);
      c.wander = w;
      if (Math.random() < .35) c.blink();
    }
    function gaze(t) {
      const name = shown(), m = MOOD[name], R = rm(), [rx, ry] = sk().range;
      const p = Math.max(0, t - c.moodAt);
      if (c.glance && t < c.glance.until && !R) return toOff(c.glance.x, c.glance.y);
      c.glance = null;
      if (c.attending || m.gaze === 'user') return userOff(t);
      if (Array.isArray(m.gaze)) return [m.gaze[0] * rx, m.gaze[1] * ry];
      if (m.gaze === 'think') return R ? [-.7 * rx, -.9 * ry] : (Math.floor(p / 1700) % 2 ? [.65 * rx, -.95 * ry] : [-.7 * rx, -.9 * ry]);
      if (m.gaze === 'sweep') return R ? [0, -.15 * ry] : [Math.sin(p / 2600 * Math.PI * 2) * rx * .95, -.15 * ry];
      if (m.gaze === 'lock') {
        const n = lockTarget();
        const cyc = name === 'asking' ? [1900, 1200] : [2600, 700];
        if (!n || (!R && p % (cyc[0] + cyc[1]) > cyc[0])) return userOff(t);
        return nodeOff(n, .5, .5);
      }
      if (R) return [0, 0];
      if (t - ptr.t < 8000) return toOff(ptr.x, ptr.y);
      if (!c.wander || t >= c.wander.next || (c.wander.node && !c.wander.node.isConnected)) pickWander(t, m);
      const w = c.wander;
      if (w.user) return userOff(t);
      if (w.node) return nodeOff(w.node, w.fx, w.fy);
      return toOff(w.x, w.y);
    }
    c.blink = (dur) => {
      if (rm()) return;
      c.blinkAt = now();
      c.blinkDur = dur || (shown() === 'sleepy' ? 460 : c.char === 'hoot' ? 240 : 150);
    };

    /* per frame */
    c.step = (t, dt) => {
      const R = rm(), name = shown(), m = MOOD[name], S = sk(), r = c.refs;
      const kE = R ? 1 : 1 - Math.exp(-dt * 11);
      ['L', 'R'].forEach((s) => { const a = c.cur[s], b = m.eyes[s]; for (const k in E0) a[k] += (b[k] - a[k]) * kE; });
      const [tx, ty] = gaze(t);
      const kG = R ? 1 : 1 - Math.exp(-dt * 15);
      c.gx += (tx - c.gx) * kG; c.gy += (ty - c.gy) * kG;
      if (!Number.isFinite(c.gx) || !Number.isFinite(c.gy)) { c.gx = 0; c.gy = 0; }
      // blinks: irregular, sometimes double; hoot sometimes does a slow owl blink
      if (!R && t >= c.nextBlink) {
        const slow = c.char === 'hoot' && name === 'idle' && Math.random() < .18;
        c.blink(slow ? 720 : 0);
        c.nextBlink = t + (Math.random() < .14 ? 280 : name === 'sleepy' ? rand(1800, 3400) : name === 'scanning' || name === 'backing-up' ? rand(4000, 7500) : rand(2200, 6400));
      }
      const bp = (t - c.blinkAt) / c.blinkDur;
      const b = bp >= 0 && bp < 1 ? Math.sin(Math.PI * bp) : 0;
      let xTop = 0;
      if (name === 'sleepy' && !R) {
        const ph = Math.max(0, t - c.moodAt) % 7600;
        if (ph > 3600 && ph < 6200) xTop = .4 * Math.min(1, (ph - 3600) / 2200);
        if (ph >= 6200 && ph < 6300 && !c.snapped) { c.snapped = true; pulse('bob'); }
        if (ph < 6200) c.snapped = false;
      }
      const [px, py] = S.par;
      ['L', 'R'].forEach((s) => {
        const g = eyeGeo(S, s, c.cur[s], c.gx, c.gy, b, xTop, 0, small), e = r.eyes[s];
        for (const k in g.pill) e.pill.setAttribute(k, g.pill[k]);
        for (const k in g.ec) e.ec.setAttribute(k, g.ec[k]);
        for (const k in g.lt) e.lt.setAttribute(k, g.lt[k]);
        for (const k in g.lb) e.lb.setAttribute(k, g.lb[k]);
        for (const k in g.arc) e.arc.setAttribute(k, g.arc[k]);
      });
      r.face.setAttribute('transform', `translate(${f2(c.gx * px)} ${f2(c.gy * py)})`);
      // body leans a little toward what it looks at; asking leans in for real
      const leanT = R ? 0 : (c.gx / S.range[0]) * (name === 'asking' ? 7 : S.lean);
      c.lean += (leanT - c.lean) * (R ? 1 : 1 - Math.exp(-dt * 5));
      r.lean.setAttribute('transform', `rotate(${f2(c.lean)} ${S.origin[0]} ${S.origin[1]})`);
      // progress (backing up)
      const pT = c.prog == null ? 0 : c.prog;
      c.progShown += (pT - c.progShown) * (R ? 1 : 1 - Math.exp(-dt * 8));
      if (r.prog) {
        r.prog.setAttribute('opacity', c.prog == null ? 0 : 1);
        r.prog.setAttribute('stroke-dasharray', `${f2(c.progShown * 100)} 100`);
      }
      // signatures
      if (c.char === 'keep') {
        const on = name === 'scanning';
        const ang = R ? 0 : Math.sin(Math.max(0, t - c.moodAt) / 2600 * Math.PI * 2) * 48;
        r.beam.setAttribute('opacity', on ? 1 : 0);
        r.beam.setAttribute('transform', `rotate(${f2(ang)} 32 6.6)`);
      } else if (c.char === 'hoot') {
        const tg = { sleepy: [22, 22], alert: [-7, -7], curious: [-9, 8], proud: [-4, -4], 'needs-you': [-5, -5], concerned: [9, 9], thinking: [3, -6] }[name] || [0, 0];
        if (!R && t > c.tuft.next && (name === 'idle' || name === 'curious' || name === 'needs-you' || name === 'all-clear')) {
          const side = Math.random() < .5 ? 'vL' : 'vR';
          c.tuft[side] += rand(-1, 1) < 0 ? -300 : 300;
          if (Math.random() < .3) c.tuft[side === 'vL' ? 'vR' : 'vL'] += 220;
          c.tuft.next = t + rand(3500, 8000);
        }
        ['L', 'R'].forEach((s, i) => {
          if (R) { c.tuft[s] = tg[i]; c.tuft[`v${s}`] = 0; }
          else {
            const v = `v${s}`;
            c.tuft[v] += ((tg[i] - c.tuft[s]) * 160 - c.tuft[v] * 13) * dt;
            c.tuft[s] += c.tuft[v] * dt;
          }
          const a = clamp(c.tuft[s], -30, 30) * (s === 'L' ? -1 : 1);
          (s === 'L' ? r.tL : r.tR).setAttribute('transform', `rotate(${f2(a)} ${s === 'L' ? 19 : 45} 19)`);
        });
      } else if (c.char === 'halo') {
        const mode = c.prog != null ? 'progress' : m.ring === 'progress' ? 'spin' : m.ring;
        let dash = null, off = 0, track = 0, op = 1;
        const tt = R ? 0 : t;
        if (mode === 'spin') { dash = '24 76'; off = -(tt / 2800 * 100) % 100; track = 1; }
        else if (mode === 'radar') { dash = '10 90'; off = -(tt / 1300 * 100) % 100; track = 1; }
        else if (mode === 'progress') { dash = `${f2(Math.max(.01, c.progShown) * 100)} 100`; off = -25; track = 1; }
        else if (mode === 'dash') { dash = '7 5'; off = 0; }
        else if (mode === 'dim') op = .55;
        r.rings.forEach((n) => {
          if (dash) n.setAttribute('stroke-dasharray', dash); else n.removeAttribute('stroke-dasharray');
          n.setAttribute('stroke-dashoffset', f2(off)); n.setAttribute('opacity', op);
        });
        r.tracks.forEach((n) => n.setAttribute('opacity', track ? .9 : 0));
        // a small satellite orbits in calm moods; behind the orb on the far side
        const calm = mode === 'idle' && !R;
        if (calm) c.sat += dt * 1.25;
        const [cx, cy, rx, ry] = S.ring;
        const sx = cx + rx * Math.cos(c.sat), sy = cy + ry * Math.sin(c.sat), behind = Math.sin(c.sat) < 0;
        [r.satB, r.satF].forEach((n) => { n.setAttribute('cx', f2(sx)); n.setAttribute('cy', f2(sy)); });
        r.satB.setAttribute('opacity', calm && behind ? 1 : 0);
        r.satF.setAttribute('opacity', calm && !behind ? 1 : 0);
      }
    };

    function pulse(name) {
      if (!PULSES.includes(name) || rm()) return;
      PULSES.forEach((p) => el.classList.remove(`kw-p-${p}`));
      void el.getBoundingClientRect();
      el.classList.add(`kw-p-${name}`);
      clearTimeout(c.timers.pulse);
      c.timers.pulse = setTimeout(() => el.classList.remove(`kw-p-${name}`), 900);
    }
    function enter(name) { const m = MOOD[name]; if (m && m.enter) pulse(m.enter); }
    function setShown(prev) {
      const n = shown();
      if (n !== prev) { c.moodAt = now(); c.wander = null; enter(n); }
      applyVars();
    }

    /* tap: look at you, little bob and a smile */
    const onTap = (e) => { if (e.button) return; c.glance = null; api.react(Math.random() < .25 ? 'wink' : 'all-clear', 1100); };
    el.addEventListener('pointerdown', onTap);

    const api = {
      el,
      mood(name) {
        const prev = shown();
        const n = MOOD[name] ? name : 'idle';
        clearTimeout(c.timers.wink); clearTimeout(c.timers.react);
        c.flash = null;
        if (n === 'wink') { c.flash = 'wink'; c.timers.wink = setTimeout(() => { const p = shown(); c.flash = null; setShown(p); }, 1300); }
        else c.base = n;
        setShown(prev);
        return api;
      },
      react(name, ms) {
        const prev = shown();
        clearTimeout(c.timers.react); clearTimeout(c.timers.wink);
        c.flash = MOOD[name] ? name : 'idle';
        setShown(prev);
        c.timers.react = setTimeout(() => { const p = shown(); c.flash = null; setShown(p); }, Math.max(200, +ms || 1400));
        return api;
      },
      progress(p) {
        c.prog = p == null ? null : clamp(+p || 0, 0, 1);
        if (c.prog == null) c.progShown = 0;
        applyVars();
        return api;
      },
      lookAt(x, y) { c.glance = { x: x - scrollX, y: y - scrollY, until: now() + 1400 }; if (Math.random() < .3) c.blink(); return api; },
      attend(on) { c.attending = !!on; if (on) c.glance = null; return api; },
      character(name) {
        if (!SKINS[name] || name === c.char) return api;
        c.char = name; render(); c.step(now(), 1); pulse('pop');
        return api;
      },
      celebrate() {
        api.react('proud', 1900);
        if (rm()) return api;
        pulse('hop');
        burst();
        return api;
      },
      destroy() {
        Object.values(c.timers).forEach(clearTimeout);
        el.removeEventListener('pointerdown', onTap);
        if (io) io.unobserve(el);
        inst.delete(c);
        el.classList.remove(...added, 'kw-tone-light', 'kw-tone-dark', ...PULSES.map((p) => `kw-p-${p}`));
        ['--kw-s', '--kw-eye', '--kw-light', '--kw-ring'].forEach((v) => el.style.removeProperty(v));
        delete el.dataset.mood; delete el.dataset.char; delete el.dataset.fx;
        el.innerHTML = '';
        el._kw = null; el._kwc = null;
      },
      /* extras (not in the brief's contract; stable) */
      tone(t) { const n = t === 'dark' ? 'dark' : 'light'; if (n !== c.tone) { c.tone = n; render(); c.step(now(), 1); } return api; },
      focus(node) { c.focusEl = node || null; return api; },
      state() { return { character: c.char, mood: c.base, shown: shown(), progress: c.prog, attending: c.attending, tone: c.tone, gaze: [c.gx, c.gy] }; },
    };

    function burst() {
      const fx = c.refs.fx, NS = 'http://www.w3.org/2000/svg';
      const cols = [LIGHT.sage, LIGHT.amber, LIGHT.violet, LIGHT.sky];
      const ring = document.createElementNS(NS, 'circle');
      ring.setAttribute('cx', 32); ring.setAttribute('cy', 32); ring.setAttribute('r', 22);
      ring.setAttribute('fill', 'none'); ring.setAttribute('stroke', LIGHT.sage); ring.setAttribute('stroke-width', 1.6);
      ring.style.transformBox = 'fill-box'; ring.style.transformOrigin = 'center';
      fx.appendChild(ring);
      ring.animate([{ transform: 'scale(.7)', opacity: .8 }, { transform: 'scale(1.45)', opacity: 0 }], { duration: 760, easing: 'cubic-bezier(.2,.8,.2,1)' }).onfinish = () => ring.remove();
      for (let i = 0; i < 8; i++) {
        const a = -Math.PI / 2 + (i - 3.5) * .42 + rand(-.12, .12), d = rand(26, 36);
        const n = document.createElementNS(NS, i % 2 ? 'circle' : 'path');
        if (i % 2) { n.setAttribute('r', 1.9); n.setAttribute('cx', 32); n.setAttribute('cy', 30); }
        else n.setAttribute('d', 'M32 26.5Q32.6 29.4 35.5 30Q32.6 30.6 32 33.5Q31.4 30.6 28.5 30Q31.4 29.4 32 26.5Z');
        n.setAttribute('fill', cols[i % 4]);
        n.style.transformBox = 'fill-box'; n.style.transformOrigin = 'center';
        fx.appendChild(n);
        const dx = Math.cos(a) * d, dy = Math.sin(a) * d * .9;
        n.animate([
          { transform: 'translate(0,0) scale(.2)', opacity: 0 },
          { transform: `translate(${dx * .7}px,${dy * .7}px) scale(1.15)`, opacity: 1, offset: .35 },
          { transform: `translate(${dx}px,${dy + 6}px) scale(.6)`, opacity: 0 },
        ], { duration: rand(820, 1050), delay: i * 18, easing: 'cubic-bezier(.2,.8,.3,1)', fill: 'backwards' }).onfinish = () => n.remove();
      }
    }

    render();
    if (opts.mood) api.mood(opts.mood);
    el._kw = api; el._kwc = c;
    inst.add(c);
    if (io) io.observe(el);
    c.step(now(), 1);
    kick();
    return api;
  }

  global.KWCompanion = {
    VERSION,
    mount,
    svg,
    characters: CHARS.slice(),
    moods: MOODS.slice(),
    labelFor: (n) => (SKINS[n] ? SKINS[n].label : ''),
    setAll(fn) { [...inst].forEach((c) => { try { fn(c.el._kw); } catch (e) { console.error(e); } }); },
    all: () => [...inst].map((c) => c.el._kw),
  };
})(window);
