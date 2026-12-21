/**
 * 说话气泡触摸窗桥（Android 独立入口，不碰 dsh-pet.js 内部）。
 *
 * 0.4.14 渲染端已自带戳破动画（`.is-popping` / 420ms / 内部 onPop 收起），
 * 所以这里只做两件宿主需要的事：
 *   1) 每 200ms 量一次当前可见的说话气泡，把包围盒报给原生 whisperBubbleRect
 *       （Kotlin 用它铺一个专用触摸窗，否则气泡 pointer-events:none 点不到）；
 *   2) Kotlin 按下时调 window.__dshPopWhisper()：对气泡派发一次合成 click，
 *       让 0.4.14 自己的戳破链路（is-popping → 420ms → onPop 收起）跑起来。
 */
(function () {
  'use strict';
  var SEL = '.dsh-pet-bubble.dsh-pet-whisper';
  var TICK_MS = 200;
  var lastRect = '';
  var lastActive = false;

  /** 当前可见、可点的说话气泡（取最后一个：最新的那层）。 */
  function findWhisper() {
    var nodes = document.querySelectorAll(SEL);
    for (var i = nodes.length - 1; i >= 0; i--) {
      var el = nodes[i];
      if (!el.classList.contains('is-on')) continue;
      if (el.classList.contains('is-popping')) continue;
      var r = el.getBoundingClientRect();
      if (r.width > 8 && r.height > 8) return el;
    }
    return null;
  }

  function nat() {
    var n = window.DshNative;
    return (n && typeof n.whisperBubbleRect === 'function') ? n : null;
  }

  function report() {
    var n = nat();
    if (n === null) return;
    var el = findWhisper();
    if (el === null) {
      if (lastActive) {
        lastActive = false;
        lastRect = '';
        try { n.whisperBubbleRect(JSON.stringify({ active: false })); } catch (e) {}
      }
      return;
    }
    var r = el.getBoundingClientRect();
    // 外扩 3px 兜住半透明描边/阴影边（点边也要能戳）
    var json = JSON.stringify({
      x: (r.left - 3) / window.innerWidth,
      y: (r.top - 3) / window.innerHeight,
      w: (r.width + 6) / window.innerWidth,
      h: (r.height + 6) / window.innerHeight,
    });
    if (json !== lastRect) {
      lastRect = json;
      lastActive = true;
      try { n.whisperBubbleRect(json); } catch (e) {}
    }
  }

  /** Kotlin 点击入口：对气泡派发一次合成 click，走 0.4.14 自带的戳破链路。 */
  window.__dshPopWhisper = function () {
    var el = findWhisper();
    if (el === null) return false;
    try {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    } catch (e) {
      return false;
    }
    // 动画期间立刻收回触摸窗，避免连点；下一拍 report 会按新状态重新铺。
    lastActive = false;
    lastRect = '';
    var n = nat();
    if (n !== null) { try { n.whisperBubbleRect(JSON.stringify({ active: false })); } catch (e) {} }
    return true;
  };

  setInterval(report, TICK_MS);
  window.addEventListener('resize', report);
  window.addEventListener('orientationchange', function () { window.setTimeout(report, 150); });
  report();
  console.log('[whisper-bridge] 触摸窗桥已挂载（200ms 轮询，__dshPopWhisper → click）');
})();
