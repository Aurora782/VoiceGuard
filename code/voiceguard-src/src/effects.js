/* =========================================================================
   VoiceGuard — 前端动效层（不依赖任何第三方库）
   参考 taste-skill / impeccable 的原则：
   - 运动只用于说明状态变化，不做无意义装饰
   - prefers-reduced-motion 下直接给结果
   - 触屏没有 hover，不依赖鼠标追踪；键盘可达
   - 只动 transform / opacity，避开布局属性
   特效：① 流体高亮 ② 卡片追光 ③ 错落浮现 ④ 原位展开 ⑤ 磁吸按钮
        ⑥ 一键总览 ⑦ 透视轮播 ⑧ 玻璃停靠栏
   ========================================================================= */
'use strict';

const REDUCE = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
const FINE = () => !!(window.matchMedia && window.matchMedia('(pointer: fine)').matches);

/* ② 卡片追光：光标位置写入 --mx/--my，由 CSS 的 radial-gradient 出光晕 */
export function initSpotlight() {
  if (!FINE()) return;
  let raf = 0;
  let pending = null;
  document.addEventListener('pointermove', (e) => {
    const el = e.target && e.target.closest ? e.target.closest('.spot') : null;
    if (!el) return;
    pending = [el, e.clientX, e.clientY];
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (!pending) return;
      const [node, x, y] = pending;
      pending = null;
      const r = node.getBoundingClientRect();
      node.style.setProperty('--mx', (x - r.left).toFixed(1) + 'px');
      node.style.setProperty('--my', (y - r.top).toFixed(1) + 'px');
    });
  }, { passive: true });
}

/* ⑤ 磁吸按钮：按钮在指针附近被轻微吸附，离开后带弹性复位 */
export function initMagnetic() {
  if (!FINE() || REDUCE()) return;
  document.querySelectorAll('.magnetic').forEach((el) => {
    el.addEventListener('pointermove', (e) => {
      const r = el.getBoundingClientRect();
      const dx = (e.clientX - (r.left + r.width / 2)) / Math.max(1, r.width / 2);
      const dy = (e.clientY - (r.top + r.height / 2)) / Math.max(1, r.height / 2);
      el.style.transform = `translate(${(dx * 7).toFixed(1)}px, ${(dy * 5).toFixed(1)}px)`;
    });
    el.addEventListener('pointerleave', () => { el.style.transform = ''; });
  });
}

/* ③ 错落浮现：滚动进入视口时依次入场（--d 控制错峰延迟） */
export function initReveal() {
  let io = null;
  if ('IntersectionObserver' in window && !REDUCE()) {
    io = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        const el = en.target;
        // 进入视口 → 浮现；离开视口 → 复位，这样向下/向上滚动回来都能再次浮现
        // （不再 unobserve，保证滚出视口后重新进入仍能触发）
        if (en.isIntersecting) el.classList.add('in');
        else el.classList.remove('in');
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
  }
  return {
    /* 路由切换：先把可见页面里的 reveal 全部复位到隐藏态，并强制一次样式计算，
       否则“移除 .in → 下一帧加回 .in”发生在同一帧里，浏览器只会直接画出终态，不会再播放过渡 */
    prepare(root) {
      if (!root) return;
      root.querySelectorAll('.reveal').forEach((el) => {
        if (REDUCE() || !io) { el.classList.add('in'); return; }
        el.classList.remove('in');
      });
      // 强制提交隐藏态（opacity:0 / translateY），为下一次加 .in 的过渡建立起点
      if (!REDUCE() && io) void root.offsetWidth;
    },
    observe(root) {
      if (!root) return;
      root.querySelectorAll('.reveal').forEach((el) => {
        if (!io || REDUCE()) { el.classList.add('in'); return; }
        io.observe(el);
      });
    }
  };
}

/* ⑦ 三卡透视轮播：中间宽主卡正面居前，左右两张细长侧卡大角度侧立、向外分开并压暗；
   约每 3.5s 自动切到下一张；鼠标悬浮在轮播区域时暂停、移出恢复；
   左右按钮 / 圆点 / 键盘 ←→ / 点击侧卡可手动切换（手动操作会重新计时）；
   主卡随指针左右位置绕 Y 轴轻微转向（仅精细指针）；减少动态效果时不自动播放、不做倾斜 */
export function initCarousel() {
  const root = document.getElementById('carousel');
  const noop = { reset() {}, pause() {}, play() {} };
  if (!root) return noop;
  const slides = Array.from(root.querySelectorAll('.car-slide'));
  if (!slides.length) return noop;
  const dots = document.getElementById('carDots');
  const prevBtn = document.getElementById('carPrev');
  const nextBtn = document.getElementById('carNext');
  const glows = ['rgba(63,224,208,.20)', 'rgba(91,140,255,.22)', 'rgba(255,181,71,.16)'];
  const AUTO_MS = 3500;
  const n = slides.length;
  let i = 0;
  let timer = 0;
  let hovering = false;   // 鼠标悬浮在轮播区域
  let kbFocus = false;    // 键盘焦点在轮播内
  let visible = true;     // 轮播位于视口且所在页面可见
  let usingKeyboard = false;

  if (dots) {
    dots.innerHTML = slides.map((_, k) =>
      `<button type="button" class="car-dot" role="tab" aria-label="第 ${k + 1} 张"></button>`
    ).join('');
  }
  const dotEls = dots ? Array.from(dots.children) : [];

  function render() {
    slides.forEach((s, k) => {
      const off = (k - i + n) % n;   // 0 = 居中主卡，1 = 右侧卡，2 = 左侧卡
      s.classList.toggle('active', off === 0);
      s.classList.toggle('next', off === 1);
      s.classList.toggle('prev', off === 2);
      s.dataset.depth = String(off);
      s.setAttribute('aria-hidden', off === 0 ? 'false' : 'true');
      s.style.removeProperty('--tilt');
    });
    dotEls.forEach((d, k) => {
      d.classList.toggle('on', k === i);
      d.setAttribute('aria-selected', k === i ? 'true' : 'false');
    });
    root.style.setProperty('--car-glow', glows[i % glows.length]);
    root.dataset.index = String(i);
  }
  const go = (next) => { i = ((next % n) + n) % n; render(); };

  /* 主卡跟随指针倾斜：以舞台中心为基准（不读被 3D 变换过的卡片矩形，避免反馈抖动），±12° 封顶 */
  function clearTilt() {
    slides.forEach((s) => s.style.removeProperty('--tilt'));
  }
  root.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch' || !FINE() || REDUCE()) return;
    const active = slides[i];
    if (!active || !e.target.closest || !e.target.closest('.car-slide.active')) { clearTilt(); return; }
    const stage = active.offsetParent;
    if (!stage) return;
    const r = stage.getBoundingClientRect();
    const dx = Math.max(-1, Math.min(1, (e.clientX - (r.left + r.width / 2)) / Math.max(1, active.offsetWidth / 2)));
    active.style.setProperty('--tilt', (dx * 12).toFixed(1) + 'deg');
  }, { passive: true });
  root.addEventListener('pointerleave', clearTilt);

  const canAuto = () => !REDUCE() && visible && !hovering && !kbFocus && !document.hidden && slides.length > 1;
  function clearAuto() {
    if (timer) { clearTimeout(timer); timer = 0; }
    root.classList.toggle('auto', false);
  }
  function syncPaused() {
    root.classList.toggle('is-paused', hovering || kbFocus);
  }
  function schedule() {
    clearAuto();
    if (!canAuto()) return;
    root.classList.add('auto');
    timer = setTimeout(() => {
      timer = 0;
      if (!canAuto()) { clearAuto(); return; }
      go(i + 1);
      schedule();
    }, AUTO_MS);
  }
  // 手动切换：立即翻页，并把自动轮播的计时清零重新开始
  const manual = (next) => { go(next); schedule(); };

  if (prevBtn) prevBtn.addEventListener('click', () => manual(i - 1));
  if (nextBtn) nextBtn.addEventListener('click', () => manual(i + 1));
  dotEls.forEach((d, k) => d.addEventListener('click', () => manual(k)));
  // 点击两侧卡片直接切到该张（主卡点击不触发切换，留给倾斜/阅读）
  slides.forEach((s, k) => s.addEventListener('click', () => { if (k !== i) manual(k); }));
  root.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); usingKeyboard = true; manual(i - 1); }
    if (e.key === 'ArrowRight') { e.preventDefault(); usingKeyboard = true; manual(i + 1); }
  });

  // 鼠标悬浮暂停：进入轮播区域即暂停（避免按钮在指针下移动），移出恢复；触摸不触发悬停暂停
  root.addEventListener('pointerenter', (e) => {
    if (e.pointerType === 'touch') return;
    hovering = true; syncPaused(); clearAuto();
  });
  root.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'touch') return;
    hovering = false; syncPaused(); schedule();
  });
  root.addEventListener('pointercancel', () => { hovering = false; syncPaused(); schedule(); });

  // 键盘操作时暂停，焦点离开轮播后恢复；鼠标点击按钮不改变暂停状态
  document.addEventListener('keydown', (e) => { if (e.key === 'Tab') usingKeyboard = true; }, true);
  root.addEventListener('pointerdown', () => { usingKeyboard = false; });
  root.addEventListener('focusin', (e) => {
    if (usingKeyboard || (e.target.matches && e.target.matches(':focus-visible'))) {
      kbFocus = true; syncPaused(); clearAuto();
    }
  });
  root.addEventListener('focusout', () => {
    if (!root.contains(document.activeElement)) {
      kbFocus = false; syncPaused(); schedule();
    }
  });

  // 切到其他页面 / 滚出视口时停止计时，回到首页可见后自动继续
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      const en = entries[entries.length - 1];
      visible = en.isIntersecting;
      if (visible) schedule(); else clearAuto();
    }, { threshold: 0.15 });
    io.observe(root);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearAuto(); else schedule();
  });
  // 系统/浏览器实时切换“减少动态效果”时立即停止或恢复自动轮播
  if (window.matchMedia) {
    const rmMq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onRm = () => { clearAuto(); if (!rmMq.matches) schedule(); };
    if (rmMq.addEventListener) rmMq.addEventListener('change', onRm);
    else if (rmMq.addListener) rmMq.addListener(onRm);
  }

  render();
  schedule();
  return {
    reset() { go(0); schedule(); },
    pause() { clearAuto(); },
    play() { schedule(); }
  };
}

/* ① 导航高亮指示条：不跟随鼠标悬停，只在路由切换（点击页面选项）后滑到当前选项并做圆角形变 */
export function initNavLiquid() {
  const nav = document.getElementById('siteNav');
  const liq = document.getElementById('navLiquid');
  if (!nav || !liq) return { update() {} };
  let current = 'home';

  function moveTo(link) {
    if (!link || link.offsetParent === null) { liq.style.opacity = '0'; return; }
    liq.style.opacity = '1';
    liq.style.width = link.offsetWidth + 'px';
    liq.style.transform = `translateX(${link.offsetLeft}px)`;
  }
  function update(route) {
    current = route || current;
    moveTo(nav.querySelector(`a[data-route="${current}"]`));
  }
  window.addEventListener('resize', () => update(current));
  return { update };
}

/* ⑧ 玻璃停靠栏：按指针到图标的距离做波浪式放大 */
export function initDock() {
  const dock = document.getElementById('dock');
  if (!dock) return;
  const items = Array.from(dock.querySelectorAll('.dock-item'));
  if (!FINE() || REDUCE()) return;
  let raf = 0;
  let mx = 0, my = 0;
  function apply() {
    raf = 0;
    for (const item of items) {
      const r = item.getBoundingClientRect();
      const d = Math.hypot(mx - (r.left + r.width / 2), my - (r.top + r.height / 2));
      const k = Math.max(0, 1 - d / 140);
      const s = 1 + k * k * 0.26;
      item.style.transform = `translateY(${(-k * k * 6).toFixed(1)}px) scale(${s.toFixed(3)})`;
    }
  }
  dock.addEventListener('pointermove', (e) => {
    mx = e.clientX; my = e.clientY;
    if (!raf) raf = requestAnimationFrame(apply);
  }, { passive: true });
  dock.addEventListener('pointerleave', () => {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    items.forEach((it) => { it.style.transform = ''; });
  });
}

/* ⑥ 一键总览：页面缩下去，四个页面卡片排列出来 */
export function initOverview() {
  const mask = document.getElementById('overview');
  const btns = Array.from(document.querySelectorAll('#overviewBtn, #overviewBtnTop'));
  const closeBtn = document.getElementById('ovClose');
  if (!mask) return { open() {}, close() {}, isOpen: () => false };
  let lastFocus = null;

  function open() {
    lastFocus = document.activeElement;
    mask.hidden = false;
    document.body.classList.add('overview-on');
    requestAnimationFrame(() => mask.classList.add('in'));
    setTimeout(() => { if (closeBtn) closeBtn.focus(); }, 30);
  }
  function close() {
    if (mask.hidden) return;
    mask.classList.remove('in');
    document.body.classList.remove('overview-on');
    setTimeout(() => { mask.hidden = true; }, REDUCE() ? 0 : 220);
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  btns.forEach((b) => b.addEventListener('click', open));
  if (closeBtn) closeBtn.addEventListener('click', close);
  mask.addEventListener('click', (e) => {
    if (e.target === mask) close();
    if (e.target.closest && e.target.closest('a[data-ov]')) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !mask.hidden) close();
  });
  return { open, close, isOpen: () => !mask.hidden };
}

/* ④ 原位展开：从来源卡片位置放大到弹窗，关闭时缩回原卡片 */
export function expandModal(mask, panel, sourceEl) {
  mask.hidden = false;
  if (!sourceEl || !panel || !panel.animate || REDUCE()) return;
  const to = panel.getBoundingClientRect();
  const from = sourceEl.getBoundingClientRect();
  if (!to.width || !to.height) return;
  const dx = (from.left + from.width / 2) - (to.left + to.width / 2);
  const dy = (from.top + from.height / 2) - (to.top + to.height / 2);
  const sx = Math.max(0.08, from.width / to.width);
  const sy = Math.max(0.06, from.height / to.height);
  panel.animate([
    { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0.4 },
    { transform: 'translate(0, 0) scale(1, 1)', opacity: 1 }
  ], { duration: 340, easing: 'cubic-bezier(.2,.8,.2,1)' });
}

export function collapseModal(mask, panel, sourceEl, done) {
  let finished = false;
  const finish = () => { if (finished) return; finished = true; mask.hidden = true; if (done) done(); };
  if (!sourceEl || !panel || !panel.animate || REDUCE() || !sourceEl.isConnected) { finish(); return; }
  const from = panel.getBoundingClientRect();
  const to = sourceEl.getBoundingClientRect();
  if (!from.width || !from.height) { finish(); return; }
  const dx = (to.left + to.width / 2) - (from.left + from.width / 2);
  const dy = (to.top + to.height / 2) - (from.top + from.height / 2);
  const sx = Math.max(0.08, to.width / from.width);
  const sy = Math.max(0.06, to.height / from.height);
  const anim = panel.animate([
    { transform: 'translate(0, 0) scale(1, 1)', opacity: 1 },
    { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0.2 }
  ], { duration: 240, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' });
  anim.onfinish = () => { anim.cancel(); finish(); };
  anim.oncancel = () => { finish(); };
}
