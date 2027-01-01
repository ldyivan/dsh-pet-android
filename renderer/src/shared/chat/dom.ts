/**
 * 对话弹窗的 DOM 装配：输入框、上传/截屏/按住说话三枚按钮、待发送图片缩略图、提示行与错误行。
 * 只建元素并把能力接上，不发送、不定位、不管关闭；录音的状态机在 chat/hear-control。
 * @module dsh-pet/src/shared/chat/dom
 */
import { type EncodedImage, encodeImageFile } from './encode.ts';
import { createHearControl } from './hear-control.ts';
import { IMAGE_ACCEPT, firstImageFromClipboard, isImageFile } from './image-pick.ts';
import { cameraIcon, micIcon, pictureIcon } from './icons.ts';
import { CHAT_MESSAGE_LIMIT, isChatMessageTooLong } from './length.ts';
import type { ChatAttachment } from './send.ts';
import { CHAT_H_PAD, CHAT_INPUT_MIN_H, CHAT_MAX_W, CHAT_MIN_W } from './styles.ts';

/** 提示自动收起的时间（ms）。 */
const HINT_MS = 2200;

/** 弹窗用到的元素与行为；挂载函数只按需接线，不重新造 DOM。 */
export interface ChatDom {
  readonly root: HTMLDivElement;
  readonly input: HTMLTextAreaElement;
  readonly err: HTMLDivElement;
  readonly shotBtn: HTMLButtonElement;
  /** 输入框与根宽度随文本自适应；挂到文档后调用一次，输入时自动重算。 */
  readonly resizeInput: () => void;
  /** 更新超长提示，不修改草稿；返回是否符合发送长度。 */
  readonly validateLength: () => boolean;
  /** 清掉待发送图片（含 file input 的值）。 */
  readonly clearAttach: () => void;
  /** 放进一张待发送图片（上传、拖拽、粘贴共用）；类型不接受或编码失败时提示并返回 false。 */
  readonly setImageFile: (file: File) => Promise<boolean>;
  /** 放进一张已编码好的图（截屏走这条：没有 File，只有 base64）。 */
  readonly setEncoded: (encoded: EncodedImage) => boolean;
  /** 当前待发送的图片；没有时 undefined。 */
  readonly getAttachment: () => ChatAttachment | undefined;
  /** 是否正在编码：发送前要等它结束，否则这条消息会漏掉图片。 */
  readonly isEncoding: () => boolean;
  /** 是否已有待发送图片（缩略图已挂上）。 */
  readonly hasAttachment: () => boolean;
  /** 临时提示（不是错误），超时自动收起。 */
  readonly flash: (text: string) => void;
  /** 从外部开录（快捷键「按住说话」用）；录不了时给一句原因，已在录时什么都不做。 */
  readonly startHear: () => void;
  /** 从外部收尾（快捷键松手用）；没在录时什么都不做。 */
  readonly stopHear: () => void;
  /** 此刻是否真的在采集；全局快捷键据此把「开/关」合成一个动作。 */
  readonly isHearing: () => boolean;
  /** 收起提示、停掉正在进行的录音并清计时器；关闭弹窗时调用。 */
  readonly dispose: () => void;
}

/** 造一枚图标按钮（图标 + 无障碍标签）。 */
function iconButton(title: string, icon: SVGElement): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'dsh-pet-chat-btn';
  btn.title = title;
  btn.setAttribute('aria-label', title);
  btn.appendChild(icon);
  return btn;
}

/** 折行后高度由内容撑开，超过 CSS 上限则在输入框内滚动。 */
function enableAutoResize(input: HTMLTextAreaElement, root: HTMLElement, updateLimit: () => boolean): () => void {
  let measureCtx: CanvasRenderingContext2D | null = null;
  const resize = (editing = false): void => {
    const ctx =
      measureCtx ?? (measureCtx = document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D);
    ctx.font = getComputedStyle(input).font; // 每次取当前计算样式（挂载前后都准）
    const textW = ctx.measureText(input.value || ' ').width;
    const w = Math.max(CHAT_MIN_W, Math.min(Math.ceil(textW + CHAT_H_PAD), CHAT_MAX_W));
    root.style.width = w + 'px'; // 根宽度跟随 → 夹回仍按实际宽
    const scrollTop = input.scrollTop;
    input.style.height = 'auto';
    input.style.height = Math.max(input.scrollHeight, CHAT_INPUT_MIN_H) + 'px';
    updateLimit();
    // 从末尾输入或粘贴时跟随光标；窗口调整时不要把在看上文的用户拉回末尾。
    input.scrollTop = editing && input.selectionStart === input.value.length ? input.scrollHeight : scrollTop;
  };
  input.addEventListener('input', () => resize(true));
  return resize;
}

/**
 * 建好弹窗的全部元素并挂到 `document.body` 下。
 *
 * @param opts - 可选的截屏实现（不传时按钮只给"当前环境不支持"的提示）与识别地址
 *   （录不了时按住说话的按钮照样在，点它给一句原因）。
 * @returns 元素引用与行为（清理附件、临时提示、自适应、释放计时器）。
 */
export function createChatDom(opts: { capture?: () => Promise<EncodedImage>; hearUrl?: string } = {}): ChatDom {
  const root = document.createElement('div');
  root.className = 'dsh-pet-chat';

  const input = document.createElement('textarea');
  input.className = 'dsh-pet-chat-input';
  input.placeholder = '说点什么…';
  input.setAttribute('aria-label', '桌宠对话消息');
  input.title = '回车发送 · Shift + 回车换行';
  input.rows = 1;

  const limit = document.createElement('div');
  limit.className = 'dsh-pet-chat-limit';
  limit.setAttribute('role', 'status');
  const validateLength = (): boolean => {
    const tooLong = isChatMessageTooLong(input.value);
    const warning = tooLong ? `超过 ${CHAT_MESSAGE_LIMIT} 字。原文已保留，请删减或分段发送。` : '';
    if (limit.textContent !== warning) limit.textContent = warning;
    limit.hidden = !tooLong;
    if (tooLong) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
    return !tooLong;
  };

  const err = document.createElement('div');
  err.className = 'dsh-pet-chat-err';
  err.style.display = 'none';

  const hint = document.createElement('div');
  hint.className = 'dsh-pet-chat-hint';
  let hintTimer = 0;
  /** 常驻提示：录音与识别期间一直显示，由调用点自己收。 */
  const showHint = (text: string): void => {
    window.clearTimeout(hintTimer);
    hint.textContent = text;
    hint.style.display = 'block';
  };
  const hideHint = (): void => {
    window.clearTimeout(hintTimer);
    hint.style.display = 'none';
  };
  const flash = (text: string): void => {
    showHint(text);
    hintTimer = window.setTimeout(hideHint, HINT_MS);
  };

  const pickBtn = iconButton('上传图片', pictureIcon());
  const shotBtn = iconButton('截取当前屏幕', cameraIcon());
  const hearUrl = typeof opts.hearUrl === 'string' ? opts.hearUrl : '';
  const micBtn = iconButton('按住说话', micIcon());
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = IMAGE_ACCEPT;
  fileInput.style.display = 'none';

  const attach = document.createElement('div');
  attach.className = 'dsh-pet-chat-attach';
  const thumb = document.createElement('img');
  thumb.className = 'dsh-pet-chat-thumb';
  thumb.alt = '已选图片';
  const attachX = document.createElement('button');
  attachX.type = 'button';
  attachX.className = 'dsh-pet-chat-attach-x';
  attachX.textContent = '✕';
  attachX.title = '移除图片';
  attachX.setAttribute('aria-label', '移除图片');
  attach.append(thumb, attachX);

  const actions = document.createElement('div');
  actions.className = 'dsh-pet-chat-actions';
  actions.append(pickBtn, shotBtn, micBtn, fileInput, attach);

  root.append(input, limit, actions, hint, err);
  document.body.appendChild(root);

  const resizeInput = enableAutoResize(input, root, validateLength);

  let attachment: ChatAttachment | undefined;
  let encoding = false;
  let capturing = false;
  const clearAttach = (): void => {
    attachment = undefined;
    attach.dataset.on = '0';
    attach.style.display = 'none';
    attach.removeAttribute('title');
    thumb.removeAttribute('src');
    fileInput.value = '';
  };
  /** 把编码结果挂上去：上传与截屏两条路共用这一处落点。 */
  const applyEncoded = (encoded: EncodedImage): boolean => {
    if (!root.isConnected) return false; // 编码完成前弹窗已关
    attachment = { mediaType: encoded.mediaType, data: encoded.base64 };
    thumb.onload = null;
    thumb.onerror = () => {
      // 某些 WebView 对 dataURL 缩略图显示异常时，至少保留附件状态和可发送数据。
      thumb.style.display = 'none';
      attach.dataset.on = '1';
      attach.style.display = 'inline-flex';
    };
    thumb.style.display = 'block';
    thumb.src = encoded.previewUrl;
    attach.dataset.on = '1';
    attach.style.display = 'inline-flex';
    attach.title = '已添加图片：' + encoded.width + '×' + encoded.height;
    flash('图片已添加');
    // 有些 WebView 下隐藏 file input 的 change 之后焦点会丢，补一次让“已添加”可被感知并可继续输入。
    try { input.focus(); } catch {}
    return true;
  };
  const setImageFile = async (file: File): Promise<boolean> => {
    // Android content:// 选图有时 MIME/扩展名缺失；只要看起来像图片或来自图片选择器就尝试解码。
    const looksImage = isImageFile(file) || String(file.type || '').startsWith('image/') || file.type === '';
    if (!looksImage) {
      flash('只支持图片文件');
      return false;
    }
    encoding = true;
    pickBtn.disabled = true;
    showHint('正在读取图片…');
    let guard = 0;
    try {
      // 整体硬超时兜底：避免 WebView 某些 File/bitmap 路径挂死导致按钮永久不可点。
      const timeout = new Promise<never>((_, reject) => {
        guard = window.setTimeout(() => reject(new Error('读取超时，请重试')), 20000);
      });
      const encoded = await Promise.race([encodeImageFile(file), timeout]);
      const ok = applyEncoded(encoded);
      if (ok) flash('图片已添加');
      return ok;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      flash('读图失败：' + msg);
      console.warn('[dsh-pet] 读图失败', msg);
      return false;
    } finally {
      if (guard) window.clearTimeout(guard);
      encoding = false;
      pickBtn.disabled = false;
      // 确保 input 可再次触发同一文件选择
      try { fileInput.value = ''; } catch {}
    }
  };

  pickBtn.addEventListener('click', () => {
    if (encoding) return;
    // Android WebView 文件选择器取消时有时不触发 change；先复位再打开，避免按钮“卡死”。
    try { fileInput.value = ''; } catch {}
    fileInput.click();
  });
  fileInput.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files[0];
    // 先清空，保证同一张图/取消后下次还能触发 change。
    try { fileInput.value = ''; } catch {}
    if (!file) return;
    void setImageFile(file);
  });
  attachX.addEventListener('click', clearAttach);
  // 粘贴图片：截图工具通常先把图放剪贴板，Ctrl+V 比"存盘再选文件"少两步。
  // 挂在根元素上而不是输入框：焦点可能停在 ✕ / 按钮上，事件照样冒泡到这里；纯文本不拦截。
  root.addEventListener('paste', (e) => {
    const file = firstImageFromClipboard(e.clipboardData);
    if (!file) return;
    e.preventDefault();
    void setImageFile(file);
  });
  // 截屏：有实现就抓一帧（流在实现里立刻停掉，不留长连接）；没有就说明当前环境不支持
  if (opts.capture) {
    const capture = opts.capture;
    shotBtn.addEventListener('click', () => {
      if (capturing) return;
      capturing = true;
      shotBtn.disabled = true;
      void capture()
        .then((encoded) => applyEncoded(encoded))
        .catch((e) => flash('截屏失败：' + (e instanceof Error ? e.message : String(e))))
        .finally(() => {
          capturing = false;
          shotBtn.disabled = false;
        });
    });
  } else {
    // Android：走原生截图桥（MediaProjection）
    const isAndroidApp =
      typeof location !== 'undefined' && location.hostname === 'appassets.androidplatform.net';
    if (isAndroidApp) {
      shotBtn.addEventListener('click', () => {
        if (capturing) return;
        const api = (window as unknown as {
          DshNative?: { captureScreenshot?: () => string };
          __dshScreenshotResult?: (id: string, json: string) => void;
        }).DshNative;
        const w = window as unknown as {
          __dshScreenshotResult?: (id: string, json: string) => void;
        };
        if (!api || typeof api.captureScreenshot !== 'function') {
          flash('当前环境不支持截屏');
          return;
        }
        capturing = true;
        shotBtn.disabled = true;
        showHint('正在准备截图…');
        try {
          const raw = api.captureScreenshot();
          let id = raw;
          try {
            const parsed = JSON.parse(raw) as { ok?: boolean; id?: string; message?: string };
            if (parsed && parsed.ok === false) {
              flash(parsed.message || '截图失败');
              capturing = false;
              shotBtn.disabled = false;
              return;
            }
            if (parsed && typeof parsed.id === 'string') id = parsed.id;
          } catch { /* raw is id */ }

          const prev = w.__dshScreenshotResult;
          w.__dshScreenshotResult = (reqId: string, json: string) => {
            if (reqId !== id) { prev?.(reqId, json); return; }
            w.__dshScreenshotResult = prev;
            try {
              const r = JSON.parse(json) as {
                ok?: boolean; dataUrl?: string; width?: number; height?: number; message?: string; reason?: string;
              };
              if (r.ok === true && typeof r.dataUrl === 'string') {
                // 走 canvas 重编码成统一 JPEG 预算，复用现有附件逻辑
                const img = new Image();
                img.onload = () => {
                  try {
                    const canvas = document.createElement('canvas');
                    canvas.width = img.naturalWidth || img.width;
                    canvas.height = img.naturalHeight || img.height;
                    canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
                    // 复用 encodeCanvas：它会产出 JPEG 预览/bytes
                    // 这里直接内联最小逻辑避免改 import 结构
                    const maxSide = 2048;
                    const scale = Math.min(1, maxSide / Math.max(canvas.width, canvas.height));
                    let src = canvas;
                    if (scale < 1) {
                      const c2 = document.createElement('canvas');
                      c2.width = Math.max(1, Math.round(canvas.width * scale));
                      c2.height = Math.max(1, Math.round(canvas.height * scale));
                      c2.getContext('2d')?.drawImage(canvas, 0, 0, c2.width, c2.height);
                      src = c2;
                    }
                    const dataUrl = src.toDataURL('image/jpeg', 0.82);
                    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
                    // 粗略字节数
                    const pad = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
                    const bytes = Math.floor((base64.length * 3) / 4) - pad;
                    const previewCanvas = document.createElement('canvas');
                    const pScale = Math.min(1, 96 / Math.max(src.width, src.height));
                    previewCanvas.width = Math.max(1, Math.round(src.width * pScale));
                    previewCanvas.height = Math.max(1, Math.round(src.height * pScale));
                    previewCanvas.getContext('2d')?.drawImage(src, 0, 0, previewCanvas.width, previewCanvas.height);
                    const previewUrl = previewCanvas.toDataURL('image/jpeg', 0.72);
                    applyEncoded({
                      base64,
                      mediaType: 'image/jpeg',
                      bytes,
                      width: src.width,
                      height: src.height,
                      resized: true,
                      previewUrl,
                    });
                  } catch (err) {
                    flash('截图失败：' + (err instanceof Error ? err.message : String(err)));
                  } finally {
                    capturing = false;
                    shotBtn.disabled = false;
                  }
                };
                img.onerror = () => {
                  flash('截图失败：图片解码失败');
                  capturing = false;
                  shotBtn.disabled = false;
                };
                img.src = r.dataUrl;
              } else if (r.reason === 'cancelled') {
                hideHint();
                capturing = false;
                shotBtn.disabled = false;
              } else {
                flash(r.message || '截图失败');
                capturing = false;
                shotBtn.disabled = false;
              }
            } catch {
              flash('截图失败');
              capturing = false;
              shotBtn.disabled = false;
            }
          };
        } catch (e) {
          flash('截图失败：' + (e instanceof Error ? e.message : String(e)));
          capturing = false;
          shotBtn.disabled = false;
        }
      });
    } else {
      shotBtn.addEventListener('click', () => flash('当前环境不支持截屏，先用上传试试'));
    }
  }

  // 语音输入：桌面/Web 按住说话；Android 用系统语音识别（点击开始/再次点击停止）。
  const isAndroidApp = typeof location !== 'undefined' && location.hostname === 'appassets.androidplatform.net';
  if (isAndroidApp) {
    micBtn.title = '语音识别（点击开始/再次点击停止）';
    micBtn.setAttribute('aria-label', micBtn.title);
  }
  const hear = createHearControl({
    micBtn,
    input,
    hint: { show: showHint, hide: hideHint, flash },
    resizeInput,
    hearUrl,
  });

  resizeInput(); // 以占位符为初始宽度

  return {
    root,
    input,
    err,
    shotBtn,
    resizeInput,
    validateLength,
    clearAttach,
    setImageFile,
    setEncoded: applyEncoded,
    getAttachment: () => attachment,
    isEncoding: () => encoding || capturing,
    hasAttachment: () => attachment !== undefined,
    flash,
    startHear: hear.start,
    stopHear: hear.stop,
    isHearing: hear.isHearing,
    dispose: () => {
      window.clearTimeout(hintTimer);
      hear.dispose();
    },
  };
}
