/**
 * 长文本气泡折行修复（Android 外挂，不改 dsh-pet.js；等效上游 cd6e10dc / #442）。
 *
 * 根因：气泡文本行带了 .pet-bub-row（display:flex），纯文本节点会变成匿名 flex item，
 * 默认 min-width:auto 不被压缩 → 长句子直接把气泡撑破。
 * 上游的修法是文本行不再用 pet-bub-row；这里是等效修补：只对那些「没有任何元素子节点」
 * 的 pet-bub-row 打标记，再用 CSS 拉回普通块级布局。
 * 带子元素的行（余额档位行、票帰行）保持 flex 不动。
 */
(function () {
  'use strict';
  var TAG = 'dsh-bubble-wrap-fix-style';
  var MARK = 'data-dsh-text-row';
  var SEL = '.dsh-pet-bubble .pet-bub-row';
  var TICK_MS = 400;

  function injectCss() {
    if (document.querySelector('style[data-plugin-css="' + TAG + '"]') !== null) return;
    var tag = document.createElement('style');
    tag.dataset.plugin = 'bubble-wrap-fix';
    tag.dataset.pluginCss = TAG;
    tag.textContent =
      SEL + '[' + MARK + ']{display:block !important;white-space:normal !important;' +
      'overflow-wrap:break-word !important;word-break:break-word !important}';
    document.head.appendChild(tag);
  }

  function scan() {
    injectCss();
    var rows = document.querySelectorAll(SEL);
    for (var i = 0; i < rows.length; i++) {
      var el = rows[i];
      if (el.getAttribute(MARK) === '1') continue;
      // 只有纯文本行才改：带子元素的行（档位/额度）必须保留 flex 排版
      if (el.children.length > 0) continue;
      if ((el.textContent || '') === '') continue;
      el.setAttribute(MARK, '1');
    }
  }

  setInterval(scan, TICK_MS);
  console.log('[bubble-wrap-fix] 气泡折行修复补丁已挂载');
})();
