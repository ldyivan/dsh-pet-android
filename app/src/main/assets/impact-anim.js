/**
 * 撞击动画（Android 独立入口，不改 dsh-pet.js；等效上游 11834b35）。
 *
 * 上游：拖拽甩出撞到屏幕边界时，从 animations.impacts 随机抽一段播（受
 * physics.impactAnimEnabled 开关控制，速度低于 1200px/s 的轻碰不播，
 * 正在播的撞击动画不会被新的撞击打断）。
 *
 * Android 的 dsh-pet.js 是旧基线（没有撞击判定），所以这里用外挂方式：
 *  1) rAF 采样每个 .dsh-pet-root 的位置 → 算瞬时速度；
 *  2) 速度方向突然反转且幅值 >= 1200 px/s → 判定为撞击；
 *  3) POST /dsh-pet-7340/anim?pet=<id> {name} → host 写 anim 叶子 → 前端一次性播放；
 *  4) 按视频时长锁定冷却期，模拟“正在播就不打断”。
 * 拖拽跟手中（.dsh-pet-hit.dragging）不判，避免尾巴甩动误触。
 */
(function () {
  'use strict';
  var API = '/dsh-pet-7340';
  var MIN_SPEED = 1200;      // px/s，与上游 IMPACT_ANIM_MIN_SPEED 同值
  var animDur = 6000;        // ms，读到视频元数据后覆盖
  var cfg = { pool: [], enabled: true, petIds: [] };
  var state = new WeakMap(); // el -> {x,y,t,vx,vy,busyUntil}
  var raf = 0;

  function loadConfig() {
    fetch(API + '/config', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) {
      var main = j && j.main;
      if (!main || typeof main !== 'object') return;
      var anims = main.animations || {};
      var pool = anims.impacts;
      cfg.pool = Array.isArray(pool) ? pool.filter(function (s) { return typeof s === 'string' && s; }) : [];
      var phys = main.physics || {};
      cfg.enabled = phys.impactAnimEnabled !== false;
      var pets = Array.isArray(main.pets) ? main.pets : [];
      // 只有 display !== 'none' 的才会被渲染（PetMulti 会过滤），这里同口径过滤，
      // 否则下标对不上，撞击会点播到错的宠物。
      cfg.petIds = pets.filter(function (p) {
        return p && p.display !== 'none';
      }).map(function (p) { return typeof p.id === 'string' ? p.id : ''; });
      if (cfg.pool.length > 0) measureDuration(cfg.pool[0]);
      console.log('[impact-anim] 池=' + JSON.stringify(cfg.pool) + ' 开关=' + cfg.enabled +
        ' 宠物=' + JSON.stringify(cfg.petIds));
    }).catch(function (e) { console.warn('[impact-anim] 读配置失败', e); });
  }

  /** 量一下撞击动画有多长，用作冷却期（这段时间里不再抢着播）。 */
  function measureDuration(name) {
    try {
      var v = document.createElement('video');
      v.preload = 'metadata';
      v.muted = true;
      v.src = '/assets/webm/' + encodeURIComponent(name) + '.webm';
      v.addEventListener('loadedmetadata', function () {
        if (isFinite(v.duration) && v.duration > 0) {
          animDur = Math.round(v.duration * 1000) + 150;
          console.log('[impact-anim] 动画时长 ' + animDur + 'ms');
        }
      });
      v.addEventListener('error', function () {
        console.warn('[impact-anim] 读不到动画时长，按默认 ' + animDur + 'ms');
      });
    } catch (e) {}
  }

  function petIdOf(index) {
    var id = cfg.petIds[index];
    if (typeof id === 'string' && id) return id;
    return index === 0 ? 'main' : 'pet' + (index + 1);
  }

  function trigger(index, speed) {
    if (!cfg.enabled || cfg.pool.length === 0) return;
    var name = cfg.pool[Math.floor(Math.random() * cfg.pool.length)];
    var id = petIdOf(index);
    var req = fetch(API + '/anim?pet=' + encodeURIComponent(id), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: name }),
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (j && j.ok === true) {
        console.log('[impact-anim] 撞击 ' + Math.round(speed) + 'px/s → ' + name + ' pet=' + id);
      } else {
        console.warn('[impact-anim] 点播被拒', j);
      }
    }).catch(function (e) { console.warn('[impact-anim] 点播异常', e); });
    void req;
  }

  function tick() {
    raf = window.requestAnimationFrame(tick);
    if (!cfg.enabled || cfg.pool.length === 0) return;
    var els = document.querySelectorAll('.dsh-pet-root');
    var now = performance.now();
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var r = el.getBoundingClientRect();
      var p = state.get(el);
      if (p === undefined) {
        state.set(el, { x: r.left, y: r.top, t: now, vx: 0, vy: 0, busyUntil: 0 });
        continue;
      }
      // 拖拽跟手中：不判撞击（方向随手指来回，会误触），并把速度清零
      var hit = el.querySelector('.dsh-pet-hit');
      if (hit !== null && hit.classList.contains('dragging')) {
        p.x = r.left; p.y = r.top; p.t = now; p.vx = 0; p.vy = 0;
        continue;
      }
      var dt = (now - p.t) / 1000;
      if (!(dt > 0.001) || dt > 0.25) { p.x = r.left; p.y = r.top; p.t = now; continue; }
      var vx = (r.left - p.x) / dt;
      var vy = (r.top - p.y) / dt;
      var hitX = p.vx * vx < 0 && Math.abs(p.vx) >= MIN_SPEED;
      var hitY = p.vy * vy < 0 && Math.abs(p.vy) >= MIN_SPEED;
      p.x = r.left; p.y = r.top; p.t = now; p.vx = vx; p.vy = vy;
      if (!hitX && !hitY) continue;
      if (now < p.busyUntil) continue;   // 上一段撞击动画还在播，不打断
      p.busyUntil = now + animDur;
      trigger(i, Math.max(Math.abs(hitX ? p.vx : 0), Math.abs(hitY ? p.vy : 0)));
    }
  }

  loadConfig();
  raf = window.requestAnimationFrame(tick);
  console.log('[impact-anim] 撞击动画补丁已挂载');
})();
