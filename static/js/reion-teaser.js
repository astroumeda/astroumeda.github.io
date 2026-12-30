// Research teaser: short video preview + slide-up panel that lazy-loads the 3D explainer (/reionization/).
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

    // ---------- preview loop (recorded from the explainer); plays only while visible, still image if motion is reduced
    const vid = sec.querySelector('video');
    if (vid && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      let near = false;
      const sync = () => { if (near && !modal.classList.contains('open')) vid.play().catch(() => {}); else vid.pause(); };
      new IntersectionObserver(es => { near = es[es.length - 1].isIntersecting; sync(); }, { rootMargin: '100px' }).observe(vid);
      new MutationObserver(sync).observe(modal, { attributes: true, attributeFilter: ['class'] });
    }
  });
})();
