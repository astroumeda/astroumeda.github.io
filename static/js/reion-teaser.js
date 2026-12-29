// Research teaser: small 2D animation + slide-up panel that lazy-loads the 3D explainer (/reionization/).
(() => {
  const TXT = {
    ja: { eyebrow: 'アニメーションで紹介', title: '宇宙再電離と銀河形成', sub: 'Cosmic Reionization & Galaxy Formation',
      lead: '宇宙で最初の銀河やブラックホールが放った光は、宇宙全体の水素を電離する“相転移”を引き起こしました。この宇宙再電離がいつ・どのように進んだのかを、JWSTやすばる望遠鏡のビッグデータとシミュレーションから探っています。',
      btn: 'アニメーションで見る', len: '約2分半', cap: '電離の泡が銀河から広がる様子（模式図）', close: '✕ 閉じる', dlg: '宇宙再電離と銀河形成：アニメーション' },
    en: { eyebrow: 'Animated introduction', title: 'Cosmic Reionization & Galaxy Formation', sub: '宇宙再電離と銀河形成',
      lead: 'Light from the first galaxies and black holes triggered a cosmic “phase transition”, ionizing the hydrogen throughout the Universe. I study when and how this reionization happened, using big data from JWST, Subaru and other telescopes together with simulations.',
      btn: 'Watch the animation', len: '~2.5 min', cap: 'Ionized bubbles growing around galaxies (schematic)', close: '✕ Close', dlg: 'Cosmic Reionization & Galaxy Formation: animation' },
  };

  document.querySelectorAll('.ri').forEach(sec => {
    const lang = sec.dataset.lang === 'en' ? 'en' : 'ja', T = TXT[lang];
    sec.querySelectorAll('[data-ri]').forEach(el => { el.textContent = T[el.dataset.ri]; });
    sec.querySelectorAll('[data-ri-label]').forEach(el => el.setAttribute('aria-label', T[el.dataset.riLabel]));

    // ---------- modal (built once per teaser, iframe loaded only when opened)
    const modal = document.createElement('div');
    modal.className = 'ri-modal';
    modal.innerHTML = `<div class="ri-backdrop"></div>
      <div class="ri-sheet" role="dialog" aria-modal="true" aria-label="${T.dlg}">
        <button class="ri-close" type="button">${T.close}</button>
        <iframe title="${T.dlg}" allow="fullscreen"></iframe></div>`;
    document.body.appendChild(modal);
    const frame = modal.querySelector('iframe'), closeBtn = modal.querySelector('.ri-close');
    let lastFocus = null, unloadTimer = 0;
    const src = sec.dataset.src + (sec.dataset.src.includes('?') ? '&' : '?') + 'lang=' + lang;
    function open() {
      clearTimeout(unloadTimer);
      lastFocus = document.activeElement;
      if (!frame.getAttribute('src') || frame.getAttribute('src') === 'about:blank') frame.src = src;
      modal.classList.add('open');
      document.documentElement.style.overflow = 'hidden';
      setTimeout(() => closeBtn.focus(), 50);
    }
    function close() {
      modal.classList.remove('open');
      document.documentElement.style.overflow = '';
      // stop the 3D scene after the slide-down animation
      unloadTimer = setTimeout(() => { frame.src = 'about:blank'; }, 600);
      if (lastFocus) lastFocus.focus();
    }
    sec.querySelectorAll('[data-ri-open]').forEach(b => b.addEventListener('click', open));
    closeBtn.addEventListener('click', close);
    modal.querySelector('.ri-backdrop').addEventListener('click', close);
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && modal.classList.contains('open')) close(); });
    modal.addEventListener('keydown', e => { if (e.key === 'Tab') { e.preventDefault(); (document.activeElement === closeBtn ? frame : closeBtn).focus(); } });

    // ---------- lightweight 2D teaser animation
    const cv = sec.querySelector('canvas'), ctx = cv.getContext('2d');
    let W = 0, H = 0, dpr = 1;
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const nodes = Array.from({ length: 34 }, () => ({ x: rnd(), y: rnd(), m: Math.pow(rnd(), 3) }));
    nodes.sort((a, b) => b.m - a.m);
    nodes.forEach((n, i) => { n.t0 = 0.08 + 0.55 * i / nodes.length; n.R = 0.07 + 0.2 * (1 - i / nodes.length); });
    const edges = [];
    nodes.forEach((n, i) => nodes.map((o, j) => [j, Math.hypot(n.x - o.x, (n.y - o.y) * 0.6)]).filter(e => e[0] > i && e[1] < 0.25)
      .sort((a, b) => a[1] - b[1]).slice(0, 3).forEach(([j]) => edges.push([n, nodes[j]])));
    const dots = [];
    edges.forEach(([a, b]) => { for (let k = 0; k < 40; k++) { const t = rnd(); const g = () => (rnd() + rnd() + rnd() - 1.5) * 0.012;
      dots.push({ x: a.x + (b.x - a.x) * t + g(), y: a.y + (b.y - a.y) * t + g() }); } });
    for (let k = 0; k < 500; k++) dots.push({ x: rnd(), y: rnd(), f: 1 });
    const rays = nodes.flatMap(n => Array.from({ length: 10 }, () => ({ n, a: rnd() * 6.283, p: rnd() })));
    function resize() { dpr = Math.min(devicePixelRatio || 1, 2); W = cv.clientWidth; H = cv.clientHeight;
      cv.width = W * dpr; cv.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); }
    new ResizeObserver(resize).observe(cv); resize();
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let visible = true; new IntersectionObserver(es => { visible = es[0].isIntersecting; }).observe(cv);
    const CYCLE = 11;
    function draw(time) {
      const u = reduce ? 0.55 : (time / 1000 % CYCLE) / CYCLE;       // 0..1 cycle
      const reion = Math.min(1, Math.max(0, (u - 0.12) / 0.7));
      const fade = u > 0.93 ? 1 - (u - 0.93) / 0.07 : u < 0.04 ? u / 0.04 : 1;
      const S = Math.max(W, H * 1.6), ox = (W - S) / 2, oy = (H - S * 0.6) / 2;
      const X = x => ox + x * S, Y = y => oy + y * S * 0.6;
      ctx.globalCompositeOperation = 'source-over'; ctx.fillStyle = '#04050b'; ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'lighter';
      // ionized bubbles
      nodes.forEach(n => { const g = Math.max(0, (reion - n.t0) / (1 - n.t0)); if (g <= 0) return; const r = n.R * g * S;
        const gr = ctx.createRadialGradient(X(n.x), Y(n.y), 0, X(n.x), Y(n.y), r);
        gr.addColorStop(0, `rgba(60,130,255,${0.10 * fade})`); gr.addColorStop(0.85, `rgba(60,130,255,${0.08 * fade})`);
        gr.addColorStop(0.97, `rgba(150,230,255,${0.28 * fade * (1 - reion * 0.8)})`); gr.addColorStop(1, 'rgba(150,230,255,0)');
        ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(X(n.x), Y(n.y), r, 0, 6.283); ctx.fill(); });
      // gas: orange when neutral, blue once inside a bubble
      dots.forEach(d => { let ion = false; for (const n of nodes) { const g = Math.max(0, (reion - n.t0) / (1 - n.t0));
          if (g > 0 && Math.hypot(d.x - n.x, (d.y - n.y) * 0.6) < n.R * g) { ion = true; break; } }
        ctx.fillStyle = ion ? `rgba(90,170,255,${(d.f ? 0.35 : 0.7) * fade})` : `rgba(255,120,50,${(d.f ? 0.3 : 0.65) * fade})`;
        ctx.fillRect(X(d.x), Y(d.y), d.f ? 1.2 : 1.6, d.f ? 1.2 : 1.6); });
      // photon streaks
      ctx.lineWidth = 1.2;
      rays.forEach(r => { const n = r.n, g = Math.max(0, (reion - n.t0) / (1 - n.t0)); if (g <= 0 || reion >= 1) return;
        const f = (time / 1000 * 0.9 + r.p) % 1, R = n.R * g * S, h = f * R, t = Math.max(0, h - R * 0.35 - 6);
        const a = Math.min(1, f / 0.08) * (1 - Math.max(0, (f - 0.7) / 0.3)) * fade;
        const cx = X(n.x), cy = Y(n.y), dx = Math.cos(r.a), dy = Math.sin(r.a);
        const lg = ctx.createLinearGradient(cx + dx * t, cy + dy * t, cx + dx * h, cy + dy * h);
        lg.addColorStop(0, 'rgba(255,220,120,0)'); lg.addColorStop(1, `rgba(255,230,150,${a})`);
        ctx.strokeStyle = lg; ctx.beginPath(); ctx.moveTo(cx + dx * t, cy + dy * t); ctx.lineTo(cx + dx * h, cy + dy * h); ctx.stroke(); });
      // galaxies
      nodes.forEach(n => { const on = Math.min(1, Math.max(0, (u - 0.04 - n.t0 * 0.15) / 0.06)) * fade; if (on <= 0) return;
        const r = (3 + 9 * Math.sqrt(n.m + 0.05)) * on, gr = ctx.createRadialGradient(X(n.x), Y(n.y), 0, X(n.x), Y(n.y), r * 2.2);
        gr.addColorStop(0, 'rgba(255,250,235,.95)'); gr.addColorStop(0.25, 'rgba(200,220,255,.45)'); gr.addColorStop(1, 'rgba(120,160,255,0)');
        ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(X(n.x), Y(n.y), r * 2.2, 0, 6.283); ctx.fill(); });
    }
    function loop(t) { if (visible) draw(t); if (!reduce) requestAnimationFrame(loop); }
    requestAnimationFrame(loop);
  });
})();
