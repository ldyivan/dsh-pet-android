/**
 * 面板落点几何：决定级联子菜单摆在父面板的哪一侧，保证不与任何已展开面板重叠。
 * 纯函数，不碰 DOM；调用方只负责读矩形与写样式。
 * @module dsh-pet/src/shared/menu/position
 */

/** 面板矩形（只需定位用到的边）。 */
export interface PanelBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** {@link pickPanelPosition} 的入参。 */
export interface PanelPositionInput {
  /** 待摆放面板的尺寸。 */
  panel: { w: number; h: number };
  /** 触发它的菜单项。 */
  item: { left: number; right: number; top: number };
  /** 它所属的那一层面板：子面板平级挂载，只有 DOM 父节点能给出正确的层。 */
  parent: { left: number; right: number; top: number };
  /** 其它已展开面板的矩形：新面板不得与其中任何一个相交。 */
  others: PanelBox[];
  /** 允许显示的范围（窗口 ∩ 工作区，视口坐标）。 */
  clamp: { x: number; y: number; w: number; h: number };
}

/** 面板与边界、面板之间的间距（px）。 */
const PANEL_GAP = 4;
const PANEL_SAFE_GAP = 8;

/**
 * 决定子面板的落点：优先不与任何已展开面板重叠，其次贴边。
 *
 * @param input - 面板尺寸、触发项/父面板矩形、其它面板矩形与 clamp 范围。
 * @returns 面板左上角在视口坐标里的落点。
 */
export function pickPanelPosition(input: PanelPositionInput): { left: number; top: number } {
  const { panel, item, parent, others, clamp } = input;
  const minLeft = clamp.x + PANEL_GAP;
  const minTop = clamp.y + PANEL_GAP;
  const maxLeft = clamp.x + clamp.w - PANEL_GAP - panel.w;
  // 用“实际可放下的高度”做 clamp，避免 panel.h 超出可用区时被 clampY 推到屏幕顶部。
  const panelH = Math.min(panel.h, Math.max(80, clamp.h - PANEL_GAP * 2));
  const maxTopByH = clamp.y + clamp.h - PANEL_GAP - panelH;
  /** 夹进 clamp；面板比 clamp 还宽/高时贴左上角。 */
  const clampX = (v: number): number => Math.max(minLeft, Math.min(v, Math.max(minLeft, maxLeft)));
  const clampY = (v: number): number => Math.max(minTop, Math.min(v, Math.max(minTop, maxTopByH)));

  // 贴底时优先使用“实际可见高度”。
  const bottomTop = clampY(clamp.y + clamp.h - PANEL_GAP - panelH);

  const hitsOther = (left: number, top: number): boolean =>
    others.some(
      (b) =>
        left < b.right + PANEL_SAFE_GAP &&
        left + panel.w > b.left - PANEL_SAFE_GAP &&
        top < b.bottom + PANEL_SAFE_GAP &&
        top + panel.h > b.top - PANEL_SAFE_GAP,
    );

  // X：优先贴在父面板右侧；放不下再翻到左侧。
  const right = parent.right + PANEL_GAP;
  const leftSide = parent.left - PANEL_GAP - panel.w;
  const xOrder =
    right + panel.w <= clamp.x + clamp.w - PANEL_GAP || leftSide < minLeft ? [right, leftSide] : [leftSide, right];

  // Y：核心规则是“跟随触发项高度伸出”。仅当下方放不下时才做最小上移（贴底）；
  // 不主动跳到屏幕顶部。
  const topAtItem = clampY(item.top);
  const fitTop = clampY(Math.min(item.top, bottomTop));
  const parentNearTop = parent.top <= clamp.y + 32;
  const yOrder = [
    topAtItem,
    fitTop,
    clampY(item.top - 24),
    clampY(item.top - 48),
    bottomTop,
    ...(parentNearTop ? [clampY(parent.top)] : []),
  ];
  const seenY = new Set<number>();
  const ys = yOrder.filter((v) => {
    const k = Math.round(v);
    if (seenY.has(k)) return false;
    seenY.add(k);
    return true;
  });

  for (const x0 of xOrder) {
    const x = clampX(x0);
    for (const y of ys) {
      if (!hitsOther(x, y)) return { left: x, top: y };
    }
  }

  // 兜底：允许重叠，但优先离触发项最近；避免向上大跳。
  let best = { left: clampX(xOrder[0]), top: fitTop, score: Number.POSITIVE_INFINITY };
  for (const x0 of xOrder) {
    const x = clampX(x0);
    for (const y of ys) {
      let overlap = 0;
      for (const b of others) {
        const iw = Math.max(0, Math.min(x + panel.w, b.right + PANEL_SAFE_GAP) - Math.max(x, b.left - PANEL_SAFE_GAP));
        const ih = Math.max(0, Math.min(y + panel.h, b.bottom + PANEL_SAFE_GAP) - Math.max(y, b.top - PANEL_SAFE_GAP));
        overlap += iw * ih;
      }
      const upward = Math.max(0, item.top - y);
      const score = overlap * 1000 + Math.abs(y - item.top) + upward * 0.8 + Math.abs(x - right) * 0.1;
      if (score < best.score) best = { left: x, top: y, score };
    }
  }
  return { left: best.left, top: best.top };
}
