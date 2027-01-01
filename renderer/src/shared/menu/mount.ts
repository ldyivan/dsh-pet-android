/**
 * 右键菜单挂载：创建 DOM、定位、点击外关闭与回调派发。
 *
 * 不决定菜单内容（归 ./tree），只负责呈现与事件。
 * 必须始终成立：卸载时必须摘掉全部监听，不留悬挂元素。
 * @module dsh-pet/src/shared/menu/mount
 */
import type { ContextMenuMount, MenuBranch, MenuLeaf, MenuNode } from './types.ts';
import { pickPanelPosition } from './position.ts';

function isBranchNode(n: MenuNode): n is MenuBranch {
  return 'children' in n && Array.isArray((n as MenuBranch).children);
}

/** 挂载一个系统风格右键菜单（级联子菜单）到 document.body，位置为视口坐标。
 *  结构：根容器零尺寸，每级面板平级挂载、按触发项屏幕位置贴边定位（优先父面板右侧，
 *  放不下翻到父面板左侧，且不与任何已展开面板重叠）。
 *  级联：悬停分支展开子面板，移到同面板的非分支项收起子面板；指针在菜单树内移动不关闭整棵菜单，
 *  整体离开（root mouseleave，软 200ms）才关闭。
 *  clamp：允许占用的矩形（视口局部坐标）；桌面传「窗口 ∩ 工作区」——宠物贴边时窗口外扩的部分
 *  会被 OS 裁掉，约束进去即可完整显示，窗口与宠物零移动。 */
export function mountContextMenu(opts: {
  tree: MenuNode[];
  x: number;
  y: number;
  onAction: (leaf: MenuLeaf) => void;
  /** 菜单被关闭（点项/点外/Esc）后的通知：挂载方据此复位自身状态（如桌面可交互标记） */
  onClose?: () => void;
  /** 菜单允许占用的矩形（视口局部坐标）；缺省 = 整个视口 */
  clamp?: { x: number; y: number; w: number; h: number };
}): ContextMenuMount {
  const { tree, x, y, onAction, onClose, clamp } = opts;
  // 防御：clamp 含非有限值（如坐标来源缺失变成 NaN）时回落整个视口，否则面板会落到 (0,0)
  const c =
    clamp && Number.isFinite(clamp.x + clamp.y + clamp.w + clamp.h)
      ? clamp
      : { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight };
  const root = document.createElement('div');
  root.className = 'dsh-pet-menu';
  root.style.left = '0px';
  root.style.top = '0px';
  root.addEventListener('contextmenu', (e) => e.preventDefault());

  let closed = false;
  /** 最近一次触屏 pointerup 的时间：紧随其后的合成 click 不再重复展开子菜单。 */
  let lastTouchUpAt = 0;
  /** 最近一次拖动滚动菜单列的时间：随后的 pointerup / click 一律不当作点选（防误触）。 */
  let lastScrollAt = 0;
  /** 拖动滚动的起判阈值（px）：小于它视为点击抖动，不改 scrollTop。 */
  const SCROLL_SLOP = 6;
  /** 当前正在拖动滚动的列（null = 没在滚）。 */
  let scrollColumn: HTMLElement | null = null;
  let scrollPointerId = -1;
  let scrollStartY = 0;
  let scrollStartTop = 0;
  let scrollMoved = false;

  /** 拖动滚动中：按指针纵向位移直接改列的 scrollTop。 */
  const onScrollMove = (e: Event): void => {
    const pe = e as PointerEvent;
    const col = scrollColumn;
    if (!col || pe.pointerId !== scrollPointerId) return;
    const dy = pe.clientY - scrollStartY;
    if (!scrollMoved) {
      if (Math.abs(dy) < SCROLL_SLOP) return;
      scrollMoved = true;
    }
    col.scrollTop = scrollStartTop - dy;
    if (pe.cancelable) pe.preventDefault();
  };
  /** 松手/取消：收监听；刚拖过就在 lastScrollAt 打点，后续 pointerup/click 不再当点选。 */
  const onScrollEnd = (e: Event): void => {
    const pe = e as PointerEvent;
    if (!scrollColumn || pe.pointerId !== scrollPointerId) return;
    if (scrollMoved) lastScrollAt = Date.now();
    scrollColumn = null;
    scrollPointerId = -1;
    scrollMoved = false;
    document.removeEventListener('pointermove', onScrollMove, true);
    document.removeEventListener('pointerup', onScrollEnd, true);
    document.removeEventListener('pointercancel', onScrollEnd, true);
  };

  // 菜单里的触摸是原生悬浮窗 dispatchTouchEvent 注入的，Chromium 不把它当滚动手势，
  // 竖向滑动由这里按指针位移自己改 scrollTop（CSS 已 touch-action:none，不会再有浏览器手势抢走
  // 或在中途发 pointercancel）。监听挂 document：手指滑出列外也能继续跟手，松手也一定收得到。
  root.addEventListener(
    'pointerdown',
    (e) => {
      const pe = e as PointerEvent;
      if (pe.pointerType === 'mouse') return;
      const target = e.target as Element | null;
      const col =
        target && typeof target.closest === 'function'
          ? (target.closest('.dsh-pet-menu-column') as HTMLElement | null)
          : null;
      if (!col || col.scrollHeight <= col.clientHeight + 1) return;
      scrollColumn = col;
      scrollPointerId = pe.pointerId;
      scrollStartY = pe.clientY;
      scrollStartTop = col.scrollTop;
      scrollMoved = false;
      document.addEventListener('pointermove', onScrollMove, true);
      document.addEventListener('pointerup', onScrollEnd, true);
      document.addEventListener('pointercancel', onScrollEnd, true);
    },
    true,
  );
  root.addEventListener(
    'pointerup',
    (e) => {
      if ((e as PointerEvent).pointerType !== 'mouse') lastTouchUpAt = Date.now();
    },
    true,
  );

  /** 每个面板当前展开的子面板（无 = 未展开）；hideChain 会沿链清除 */
  const openChild = new Map<HTMLElement, HTMLElement>();
  // 面板平级挂载到 root，祖先关系必须来自菜单树，而不是 parentElement。
  const parentPanel = new Map<HTMLElement, HTMLElement>();
  /** 指针整体离开菜单树的兜底关闭定时器（root mouseover 重新进入即取消） */
  let leaveTimer: number | null = null;

  /** Android 原生菜单捕获层只在打开时量了一次矩形；子菜单展开/收起后要刷新，否则点击会被当成“菜单外”。 */
  let notifyRaf = 0;
  const notifyMenuLayoutChanged = (): void => {
    const api = (window as unknown as { DshNative?: { setMenuOpen?: (open: boolean) => void } }).DshNative;
    if (!api || typeof api.setMenuOpen !== 'function') return;
    if (notifyRaf) window.cancelAnimationFrame(notifyRaf);
    notifyRaf = window.requestAnimationFrame(() => {
      notifyRaf = 0;
      try { api.setMenuOpen!(true); } catch {}
    });
  };

  /** 关闭某面板及其后代面板整条链（display:none + 清 openChild 链） */
  const hideChain = (panel: HTMLElement): void => {
    panel.style.display = 'none';
    const child = openChild.get(panel);
    if (child) {
      openChild.delete(panel);
      hideChain(child);
    }
    notifyMenuLayoutChanged();
  };

  /** 把子面板摆到触发项旁边：优先父面板右侧，放不下翻到父面板左侧，
   *  且不与任何已展开面板重叠；贴边时夹进 clamp。 */
  const showPanel = (panel: HTMLElement, item: HTMLElement): void => {
    const rect = item.getBoundingClientRect();
    panel.style.left = '';
    panel.style.top = '';
    panel.style.display = 'block';
    const parentEl = item.parentElement as HTMLElement | null;
    const pr = parentEl ? parentEl.getBoundingClientRect() : rect;
    // 祖先面板不算“要避让的其他面板”：子菜单天然从父面板边缘伸出，可能与更上级面板相邻/层叠，
    // 若把祖先也算进去会把位置推偏（尤其三级菜单）。
    const ancestors = new Set<HTMLElement>();
    let cur: HTMLElement | null = parentEl;
    while (cur) {
      if (cur.classList.contains('dsh-pet-menu-column')) ancestors.add(cur);
      cur = parentPanel.get(cur) ?? null;
    }
    const pick = pickPanelPosition({
      panel: { w: panel.offsetWidth, h: panel.offsetHeight },
      item: { left: rect.left, right: rect.right, top: rect.top },
      parent: { left: pr.left, right: pr.right, top: pr.top },
      // 排除自己和祖先链：只避让同级/无关的已展开面板。
      others: Array.from(root.querySelectorAll<HTMLElement>('.dsh-pet-menu-column'))
        .filter((p) => p !== panel && !ancestors.has(p) && p.style.display !== 'none')
        .map((p) => {
          const b = p.getBoundingClientRect();
          return { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
        }),
      clamp: { x: c.x, y: c.y, w: c.w, h: c.h },
    });
    panel.style.left = pick.left + 'px';
    panel.style.top = pick.top + 'px';
    panel.dataset.openAt = String(Date.now());
    notifyMenuLayoutChanged();
  };

  /** 构建一层面板；分支项的子面板平级挂到 root 下、不嵌套。
   *  面板先入 DOM、子面板后入，层级越深绘制越靠上（子菜单盖在父菜单上层）。 */
  const buildPanel = (nodes: MenuNode[]): HTMLElement => {
    const panel = document.createElement('div');
    panel.className = 'dsh-pet-menu-column';
    panel.style.display = 'none';
    // 桌面 clamp：把列高封顶到可视矩形内（否则 62vh 相对的是窗口高度，可视区更小时仍会溢出被裁）
    if (clamp) panel.style.maxHeight = Math.min(460, Math.max(120, c.h - 16)) + 'px';
    root.appendChild(panel);
    for (const node of nodes) {
      const item = document.createElement('div');
      item.className = 'dsh-pet-menu-item';
      if (isBranchNode(node)) {
        item.classList.add('dsh-pet-menu-branch');
        const label = document.createElement('span');
        label.className = 'dsh-pet-menu-label';
        label.textContent = node.label;
        const arrow = document.createElement('span');
        arrow.className = 'dsh-pet-menu-arrow';
        arrow.textContent = '▸';
        item.appendChild(label);
        item.appendChild(arrow);
        const childPanel = buildPanel(node.children); // 递归：子面板已入树（晚于本面板）
        parentPanel.set(childPanel, panel);
        // 悬停分支：先收掉本面板其它分支已展开的子面板链，再展开当前的。
        // 指针在本菜单树内移动绝不自动收起——跨 4px 缝隙或面板间隙都不会触发关闭。
        const openBranch = (): void => {
          const prev = openChild.get(panel);
          if (prev && prev !== childPanel) hideChain(prev);
          openChild.set(panel, childPanel);
          showPanel(childPanel, item);
        };
        let openTimer: number | null = null;
        const cancelOpen = (): void => {
          if (openTimer !== null) {
            window.clearTimeout(openTimer);
            openTimer = null;
          }
        };
        // 触屏/触摸板上 mouseenter 可能在“点击/抬手”瞬间命中刚出现的下级项，导致误触。
        // 延迟展开，给手指离开/滚动留时间；click/touchend 仍可立即展开。
        item.addEventListener('mouseenter', () => {
          cancelOpen();
          openTimer = window.setTimeout(() => {
            openTimer = null;
            openBranch();
          }, 180);
        });
        item.addEventListener('mouseleave', cancelOpen);
        // 触屏：按下不能立刻展开子菜单——否则手指一碰到「查询列表」这种分支项，
        // 子菜单就盖上来，列表根本滑不动（用户反馈的“二级菜单无法滚动”）。
        // 改为：按下只记起点，抬手时位移小于阈值（= 没在滑动）才展开。
        let downX = 0;
        let downY = 0;
        let downAt = 0;
        item.addEventListener('pointerdown', (e) => {
          if (e.pointerType === 'mouse') return;
          downX = e.clientX;
          downY = e.clientY;
          downAt = Date.now();
        });
        item.addEventListener('pointerup', (e) => {
          if (e.pointerType === 'mouse') return;
          if (downAt === 0) return;
          const moved = Math.abs(e.clientX - downX) + Math.abs(e.clientY - downY);
          downAt = 0;
          // 滑动了（或按太久）= 用户在滚列表，不展开子菜单
          if (moved > 8) return;
          // 自己驱动的滚动刚结束（位移可能不足 8px）：也不展开
          if (Date.now() - lastScrollAt < 350) return;
          cancelOpen();
          openBranch();
        });
        item.addEventListener('pointercancel', () => {
          downAt = 0;
        });
        item.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          // 触摸的 click 紧跟在 pointerup 后：已由 pointerup 展开过了（或刚滑完），
          // 这里只给鼠标/键盘点击（无 pointerup 路径）补展开，避免滑完列表又弹出子菜单。
          if (e.detail === 0 || Date.now() - lastTouchUpAt > 600) {
            cancelOpen();
            openBranch();
          }
        });
      } else {
        // 叶子项不展开子菜单；进入时收起同面板已展开的子面板链，否则它会一直挂着
        item.addEventListener('mouseenter', () => {
          const prev = openChild.get(panel);
          if (prev) hideChain(prev);
        });
        // 缩略图必须在 label 之前：菜单项是 flex 行，图片靠左、文字紧随其后。
        // 只给配图叶子带 thumb，其余项结构不变（不占位、不改变行高）。
        if (node.thumb) {
          const thumb = document.createElement('img');
          thumb.className = 'dsh-pet-menu-thumb';
          thumb.src = node.thumb;
          thumb.alt = '';
          thumb.draggable = false;
          // 菜单面板可滚动：可视区外的图不必立刻下载（27 张原图共约 4.6MB）。
          thumb.loading = 'lazy';
          thumb.decoding = 'async';
          item.appendChild(thumb);
          // 图与文字的间距单独收窄（菜单默认 14px 是给「文字 ↔ 箭头」的，配图看着太散）
          item.classList.add('dsh-pet-menu-item-pic');
        }
        const label = document.createElement('span');
        label.className = 'dsh-pet-menu-label';
        label.textContent = node.label;
        item.appendChild(label);
        // 右侧灰色提示（如快捷键）：与 label 同一 flex 行，space-between 自动贴右
        if (node.hint) {
          const hint = document.createElement('span');
          hint.className = 'dsh-pet-menu-hint';
          hint.textContent = node.hint;
          item.appendChild(hint);
        }
        item.addEventListener('click', (e) => {
          // 防误触：刚拖动滚过菜单列，这次的 click 不算点选。
          if (Date.now() - lastScrollAt < 350) {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          // 防误触：子菜单刚在同一位置展开时，合成 click 可能落到新出现的叶子上。
          const panelEl = item.parentElement as HTMLElement | null;
          const openedAt = panelEl ? Number(panelEl.dataset.openAt || '0') : 0;
          if (openedAt && Date.now() - openedAt < 350) {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          close();
          onAction(node);
        });
      }
      panel.appendChild(item);
    }
    return panel;
  };

  const rootPanel = buildPanel(tree);
  rootPanel.style.display = 'block';

  // 必须先 append 到文档：未入文档时量不到面板尺寸，一切「静默无显示」
  document.body.appendChild(root);

  // 根面板定位：按 (x,y) 下落，超出 clamp 矩形时夹回（与子面板同一套逻辑但无触发项）
  rootPanel.style.left = '';
  rootPanel.style.top = '';
  const rw = rootPanel.offsetWidth;
  const rh = rootPanel.offsetHeight;
  rootPanel.style.left = Math.max(c.x + 4, Math.min(x, c.x + c.w - rw - 4)) + 'px';
  rootPanel.style.top = Math.max(c.y + 4, Math.min(y, c.y + c.h - rh - 4)) + 'px';

  // 指针整体离开菜单树（离开全部面板的并集）→ 200ms 后关闭整棵菜单；
  // 期间任何指针移动（mouseover 冒泡到 root）都视为仍在菜单内，取消关闭
  root.addEventListener('mouseleave', () => {
    if (leaveTimer !== null) window.clearTimeout(leaveTimer);
    leaveTimer = window.setTimeout(() => {
      leaveTimer = null;
      close();
    }, 200);
  });
  root.addEventListener('mouseover', () => {
    if (leaveTimer !== null) {
      window.clearTimeout(leaveTimer);
      leaveTimer = null;
    }
  });

  const onDocPointerDown = (e: MouseEvent): void => {
    if (closed) return;
    if (root.contains(e.target as Node)) return;
    close();
  };
  const onDocKeyDown = (e: KeyboardEvent): void => {
    if (closed) return;
    if (e.key === 'Escape') close();
  };
  document.addEventListener('mousedown', onDocPointerDown, true);
  // Android 移植：触摸屏上只监听 mousedown 时点菜单外收不掉（原生触摸注入不一定补发 mousedown）。
  document.addEventListener('touchstart', onDocPointerDown as unknown as EventListener, { capture: true, passive: true });
  document.addEventListener('keydown', onDocKeyDown, true);

  const close = (): void => {
    if (closed) return;
    closed = true;
    if (leaveTimer !== null) window.clearTimeout(leaveTimer);
    // 拖动滚动中菜单被关掉：把挂在 document 上的滚动监听一并摘掉，不留悬挂监听。
    scrollColumn = null;
    scrollPointerId = -1;
    scrollMoved = false;
    document.removeEventListener('pointermove', onScrollMove, true);
    document.removeEventListener('pointerup', onScrollEnd, true);
    document.removeEventListener('pointercancel', onScrollEnd, true);
    leaveTimer = null;
    document.removeEventListener('mousedown', onDocPointerDown, true);
    document.removeEventListener('touchstart', onDocPointerDown as unknown as EventListener, { capture: true } as EventListenerOptions);
    document.removeEventListener('keydown', onDocKeyDown, true);
    root.remove();
    if (onClose) onClose();
  };

  return { el: root, close };
}
