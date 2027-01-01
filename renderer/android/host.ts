/**
 * Android 宿主半侧（原 src/host 的等价实现，跑在 WebView 里）。
 *
 * 原项目的宿主是 Node 进程：读配置、合并校验、维护 /state、调模型、发通知。
 * Android 没有 Node，这里用同一份 shared 契约在 JS 侧重建**最小但形状一致**的宿主：
 *
 *   - 配置：内置 assets/config.jsonc + 用户层 main-config.jsonc（顶层整段替换，与原合并口径一致）
 *   - 状态：叶子 { counter, data } + 顶层 counter + 长轮询（与 openapi.yaml 完全同构）
 *   - 动作：whisper / chat / balance / anim / position / throw / lock / bubble-clear / pet-display
 *   - 素材：/thumb 转发到本地 webm 目录，/pic /font 由 WebViewAssetLoader 直接映射
 *   - 平台：模型调用、通知、触摸层跟随经 Kotlin 桥（native.ts）
 *
 * 原则沿用原项目：**能力缺失就显式失败**，绝不伪造余额或假装模型调用成功。
 */
import { native } from './native';
import { petBridge } from './petbridge';
import { readPose } from '../src/client/pose';

type Leaf = { counter: number; data: unknown };
type State = {
  counter: number;
  sections: Record<string, Leaf>;
  pets: Record<string, Record<string, Leaf>>;
};

const ROUTE_SEG = '/dsh-pet-7340';

/**
 * 从请求路径里提取 API rest（`/state`、`/config` 等）。
 * 兼容两种形态：
 *  - 旧/标准：`/dsh-pet-7340/state`
 *  - 0.4.14 客户端按 document.baseURI 推出的挂载前缀形态：
 *    baseURI=https://appassets.androidplatform.net/assets/index.html 时
 *    ROUTE_PATH 会变成 `/assets/index.html/dsh-pet-7340`，请求落在
 *    `/assets/index.html/dsh-pet-7340/state`。不能靠“页面在 /assets/ 下就把 API 置空”
 *    来处理——那会把 rest 误判成整个路径，导致全部 404（宠物不显示）。
 */
function matchApi(pathname: string): string | null {
  if (pathname === ROUTE_SEG || pathname.startsWith(ROUTE_SEG + '/')) {
    const rest = pathname.slice(ROUTE_SEG.length);
    return rest === '' ? '/' : rest;
  }
  const marker = ROUTE_SEG + '/';
  const i = pathname.indexOf(marker);
  if (i >= 0) return pathname.slice(i + ROUTE_SEG.length);
  if (pathname.endsWith(ROUTE_SEG)) return '/';
  return null;
}

/* ------------------------------------------------------------------ JSONC */

/** 去注释（字符串内的 // 与 /* 不误伤） */
function stripJsonc(src: string): string {
  let out = '';
  let i = 0;
  let inStr = false;
  let inLine = false;
  let inBlock = false;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (inLine) {
      if (c === '\n') {
        inLine = false;
        out += c;
      }
      i++;
      continue;
    }
    if (inBlock) {
      if (c === '*' && n === '/') {
        inBlock = false;
        i += 2;
        continue;
      }
      i++;
      continue;
    }
    if (inStr) {
      out += c;
      if (c === '\\') {
        out += n ?? '';
        i += 2;
        continue;
      }
      if (c === '"') inStr = false;
      i++;
      continue;
    }
    if (c === '"') {
      inStr = true;
      out += c;
      i++;
      continue;
    }
    if (c === '/' && n === '/') {
      inLine = true;
      i += 2;
      continue;
    }
    if (c === '/' && n === '*') {
      inBlock = true;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  // 去尾逗号（JSONC 允许，JSON.parse 不允许）
  return out.replace(/,(\s*[}\]])/g, '$1');
}

function parseJsonc(text: string, label: string): Record<string, unknown> {
  try {
    const v = JSON.parse(stripJsonc(text));
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('顶层不是对象');
    return v as Record<string, unknown>;
  } catch (e) {
    // 原项目性格：配置写错要大声报错，不静默兜底
    console.error('[dsh-pet] ' + label + ' 解析失败：' + (e instanceof Error ? e.message : String(e)));
    return {};
  }
}

/* ----------------------------------------------------------------- config */

let builtinConfig: Record<string, unknown> = {};
let userConfig: Record<string, unknown> = {};
let configLoaded = false;

/** 宠物宽度默认占视口宽度的比例（设置页滑条可改） */
const PET_RATIO_DEFAULT = 0.42;
/** 用户可调上限：0.40~1.60（原生设置页滑条同区间，两侧必须同步） */
const PET_RATIO_MAX = 1.60;
const PET_RATIO_MIN = 0.40;

/**
 * UI 设置（原生设置页写 filesDir/ui-settings.json）。
 * 单独一份而不往 main-config.jsonc 里塞：那份是原项目契约（JSONC 文本，写错一个字符就整份配置归零），
 * 而这些是手机专属的显示偏好，不应该能把宠物弄没。
 */
type UiSettings = {
  /** 宠物宽度 / 视口宽度（0.40~1.60） */
  sizeRatio: number;
  /** 整体不透明度（0.2~1） */
  opacity: number;
  /** 点击音效 */
  clickSound: boolean;
  /** 同时显示几只（1~3） */
  petCount: number;
  /** 台词库（点击随机弹一句） */
  sayings: string[];
};
function uiSettings(): UiSettings {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(native.readUiSettings() || '{}') as Record<string, unknown>;
  } catch {
    raw = {};
  }
  const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const sayings = Array.isArray(raw.sayings)
    ? (raw.sayings as unknown[])
        .filter((x): x is string => typeof x === 'string' && x.trim() !== '')
        .map((x) => x.trim())
    : [];
  return {
    sizeRatio: Math.min(1.6, Math.max(PET_RATIO_MIN, num(raw.sizeRatio, PET_RATIO_DEFAULT))),
    opacity: Math.min(1, Math.max(0.2, num(raw.opacity, 1))),
    clickSound: raw.clickSound !== false,
    petCount: Math.min(3, Math.max(1, Math.round(num(raw.petCount, 1)))),
    sayings,
  };
}
/**
 * Android 上 display 只有两种语义：显示 / 暂时隐藏。
 * 原项目的 web/desktop 是「浏览器页 / 桌面窗口」两种表面，手机上悬浮层就是桌面本身，
 * 两者无法区分（这正是「选了仅桌面就不见了」的根因：客户端按 isWebVisible 过滤）。
 * 因此这里统一归一：只有 'none' 隐藏，其余一律显示。
 */
const normDisplay = (d: unknown): string => (d === 'none' ? 'none' : 'both');
/**
 * 手机屏幕适配：
 *  1) size 一律按视口宽度重算（桌面端 462 是窗口 px，手机视口只有 360~430px）；
 *  2) display 归一（只有 none / 显示）；
 *  3) 按用户设置复制多只宠物（第 2~4 只换角落，避免重叠）。
 */
function adaptPetsForScreen(main: Record<string, unknown>): Record<string, unknown> {
  const vw = window.innerWidth;
  const ui = uiSettings();
  const list = Array.isArray(main.pets) ? (main.pets as Array<Record<string, unknown>>) : null;
  if (list === null) return main;
  const size = vw > 0 ? Math.max(96, Math.min(Math.round(vw * ui.sizeRatio), Math.round(vw * 1.6), Math.round(window.innerHeight * 1.2))) : 462;
  // 关键：配置里 sizePercent（人物本体占屏宽百分比，默认 20）会在 shared/pet-size 里再夹一次：
  //   allowed = vw * sizePercent / 100 / 0.375
  // 默认 20% 时 allowed ≈ vw * 0.533 —— 这就是「大小滑到 50% 以上没变化」的真正原因：
  // 设置页把 sizeRatio 调大，但渲染层被 sizePercent 卡在 53% 屏宽。
  // 这里按当前 sizeRatio 反推所需百分比（×37.5），并留 1% 余量，保证 size 是唯一上限。
  const neededPercent = Math.min(150, Math.ceil(ui.sizeRatio * 37.5) + 1);
  const pets: Array<Record<string, unknown>> = list.map((p) => {
    const own = typeof p.sizePercent === 'number' && Number.isFinite(p.sizePercent) ? p.sizePercent : 0;
    return {
      ...p,
      size,
      sizePercent: Math.max(own, neededPercent),
      display: normDisplay(p.display),
    };
  });
  const corners = ['bottom-right', 'bottom-left', 'top-left', 'top-right'];
  const base = pets[0];
  while (base !== undefined && pets.length < ui.petCount) {
    const n = pets.length;
    const name = typeof base.name === 'string' ? base.name : '小女仆';
    const pos = base.position && typeof base.position === 'object' ? (base.position as Record<string, unknown>) : {};
    pets.push({
      ...base,
      id: 'pet' + (n + 1),
      name: name + '·' + (n + 1),
      position: { ...pos, corner: corners[n % corners.length] },
    });
  }
  while (pets.length > ui.petCount && pets.length > 1) pets.pop();
  return { ...main, pets };
}
/** 成品聚合：{ main: 合并后的条目 }。顶层整段替换（与原 host 口径一致）。 */
function mergedConfig(): Record<string, Record<string, unknown>> {
  return { main: adaptPetsForScreen({ ...builtinConfig, ...userConfig }) };
}

function reloadUserConfig(): void {
  const raw = native.readUserConfig();
  userConfig = raw.trim() === '' ? {} : parseJsonc(raw, 'main-config.jsonc');
}
/**
 * 把 UI 设置里的透明度贴到渲染容器上。
 * WebView 整页透明，只能靠元素 opacity（宠物/气泡/菜单一起变，不会只透半只）。
 */
function applyUiPrefs(): void {
  const app = document.getElementById('dsh-pet-app');
  // 透明度改由原生窗口 alpha 控制（PetService.applyWindowOpacity）：窗口级合成最可靠，
  // 不依赖 evaluateJavascript 是否回到页面、也不怕 React 重挂容器样式。
  // 这里必须保持 1，否则会和窗口 alpha 叠乘，滑到 30% 实际只剩 9%。
  if (app !== null) app.style.opacity = '1';
}
/** 点击时随机弹一句台词（台词库为空则什么都不做） */
function sayRandom(petId: string): void {
  const list = uiSettings().sayings;
  if (list.length === 0) return;
  const text = list[Math.floor(Math.random() * list.length)];
  writePet(petId, 'say', { text });
}

async function loadConfigs(): Promise<void> {
  try {
    const r = await realFetch('config.jsonc', { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    builtinConfig = parseJsonc(await r.text(), 'assets/config.jsonc');
  } catch (e) {
    console.error('[dsh-pet] 内置配置加载失败：' + (e instanceof Error ? e.message : String(e)));
    builtinConfig = {};
  }
  reloadUserConfig();
  configLoaded = true;
}

/** 当前生效的宠物列表（供触摸层跟随与定时任务用） */
function currentPets(): Array<Record<string, unknown>> {
  const main = mergedConfig().main;
  const list = Array.isArray(main.pets) ? (main.pets as Array<Record<string, unknown>>) : [];
  return list;
}

/* ------------------------------------------------------------------ state */

let counter = 0;
const sections: Record<string, Leaf> = {};
const pets: Record<string, Record<string, Leaf>> = {};
let waiters: Array<() => void> = [];

function notifyWaiters(): void {
  const list = waiters;
  waiters = [];
  for (const w of list) w();
}

function writeSection(name: string, data: unknown): void {
  sections[name] = { counter: ++counter, data };
  notifyWaiters();
}

function writePet(petId: string, name: string, data: unknown): void {
  const entry = pets[petId] ?? (pets[petId] = {});
  entry[name] = { counter: ++counter, data };
  notifyWaiters();
}

function snapshot(): State {
  return { counter, sections, pets };
}

/** 长轮询：版本没变就挂起，直到任意叶子被写或超时（上限 10s，与契约一致） */
function waitForChange(since: number, timeoutMs: number): Promise<void> {
  if (counter !== since) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      resolve();
    };
    waiters.push(finish);
    setTimeout(finish, Math.max(0, Math.min(timeoutMs, 10000)));
  });
}

/** 梦话指令（与上游 host/whisper.ts 的 SLEEP_TALK_INSTRUCTION 同一句） */
const SLEEP_TALK_INSTRUCTION =
  '你正在睡觉，随便嘟囔一句梦话，一句就好，20 字以内；含糊、半梦半醒，不要清醒地回应任何人。';



/* --------------------------------------------------------- 待办 / 笔记存储 */

/** 待办与笔记存在 WebView 的 localStorage（应用私有目录里，无需原生桥）。 */
const TODOS_KEY = 'dsh-pet:todos:v1';
const NOTES_KEY = 'dsh-pet:notes:v1';

interface TodoRecord {
  id: string;
  text: string;
  dueAt: number | null;
  done: boolean;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
  lastRemindedAt: number | null;
}

interface NoteRecord {
  id: string;
  title: string;
  body: string;
  category: string | null;
  isPinned: boolean;
  isArchived: boolean;
  todoId: string | null;
  createdAt: number;
  updatedAt: number;
}

let todoSeq = 0;
let noteSeq = 0;
const TODO_TEXT_MAX = 200;
const DEFAULT_NOTE_TITLE = '未命名笔记';
const NOTE_TITLE_MAX = 100;
const NOTE_BODY_MAX = 5000;
const NOTE_CATEGORY_MAX = 32;

function lsGet(key: string): unknown {
  try {
    // Android：笔记/待办与原生主页面同源（Store.notes.json / todos.json）
    const n = window.DshNative as any;
    if (key === TODOS_KEY && n && typeof n.readTodosJson === 'function') {
      const raw = String(n.readTodosJson() || '');
      if (raw.trim() !== '') return JSON.parse(raw);
      // 兼容旧版本：从 localStorage 迁移一次
      const legacy = window.localStorage.getItem(key);
      if (legacy) {
        const parsed = JSON.parse(legacy);
        if (n && typeof n.writeTodosJson === 'function') n.writeTodosJson(JSON.stringify(parsed));
        return parsed;
      }
      return null;
    }
    if (key === NOTES_KEY && n && typeof n.readNotesJson === 'function') {
      const raw = String(n.readNotesJson() || '');
      if (raw.trim() !== '') return JSON.parse(raw);
      const legacy = window.localStorage.getItem(key);
      if (legacy) {
        const parsed = JSON.parse(legacy);
        if (n && typeof n.writeNotesJson === 'function') n.writeNotesJson(JSON.stringify(parsed));
        return parsed;
      }
      return null;
    }
    const raw = window.localStorage.getItem(key);
    return raw === null ? null : (JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

function lsSet(key: string, value: unknown): boolean {
  try {
    const n = window.DshNative as any;
    const json = JSON.stringify(value);
    if (key === TODOS_KEY && n && typeof n.writeTodosJson === 'function') {
      const ok = !!n.writeTodosJson(json);
      if (ok) return true;
    }
    if (key === NOTES_KEY && n && typeof n.writeNotesJson === 'function') {
      const ok = !!n.writeNotesJson(json);
      if (ok) return true;
    }
    window.localStorage.setItem(key, json);
    return true;
  } catch {
    console.warn('[dsh-pet] 本地存储写入失败：' + key);
    return false;
  }
}

function normalizeTodoText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (text === '' || Array.from(text).length > TODO_TEXT_MAX) return null;
  return text;
}

function normalizeTodoDueAt(raw: unknown): { ok: true; value: number | null } | { ok: false } {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== 'number' || !Number.isFinite(raw) || Math.abs(raw) > 8.64e15) return { ok: false };
  return { ok: true, value: raw };
}

function sortTodos(list: TodoRecord[]): TodoRecord[] {
  return [...list].sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    if (a.done) return (b.completedAt ?? 0) - (a.completedAt ?? 0);
    const aDue = a.dueAt ?? Number.POSITIVE_INFINITY;
    const bDue = b.dueAt ?? Number.POSITIVE_INFINITY;
    if (aDue !== bDue) return aDue - bDue;
    return a.createdAt - b.createdAt;
  });
}

function readTodoRecords(): TodoRecord[] {
  const raw = lsGet(TODOS_KEY);
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { todos?: unknown }).todos)
    ? ((raw as { todos: unknown[] }).todos)
    : [];
  const out: TodoRecord[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(r.id)) continue;
    const text = typeof r.text === 'string' ? r.text : '';
    const due = normalizeTodoDueAt(r.dueAt);
    if (!due.ok) continue;
    out.push({
      id: r.id,
      text,
      dueAt: due.value,
      done: r.done === true,
      createdAt: typeof r.createdAt === 'number' ? r.createdAt : 0,
      updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : 0,
      completedAt: typeof r.completedAt === 'number' ? r.completedAt : null,
      lastRemindedAt: typeof r.lastRemindedAt === 'number' ? r.lastRemindedAt : null,
    });
  }
  return out;
}

function loadTodosList(): TodoRecord[] {
  return sortTodos(readTodoRecords());
}

function saveTodos(list: TodoRecord[]): boolean {
  return lsSet(TODOS_KEY, { version: 1, todos: list });
}

function createTodo(text: string, dueAt: number | null): TodoRecord | null {
  const at = Date.now();
  const next: TodoRecord = {
    id: 'todo-' + at.toString(36) + '-' + (++todoSeq).toString(36),
    text,
    dueAt,
    done: false,
    createdAt: at,
    updatedAt: at,
    completedAt: null,
    lastRemindedAt: null,
  };
  const list = readTodoRecords();
  list.push(next);
  if (!saveTodos(list)) return null;
  return { ...next };
}

function updateTodo(id: string, patch: { text?: string; dueAt?: number | null; done?: boolean }): TodoRecord | null {
  const list = readTodoRecords();
  const index = list.findIndex((t) => t.id === id);
  if (index < 0) return null;
  const prev = list[index]!;
  const at = Date.now();
  const next: TodoRecord = { ...prev, updatedAt: at };
  if (patch.text !== undefined) next.text = patch.text;
  if (patch.dueAt !== undefined) {
    next.dueAt = patch.dueAt;
    next.lastRemindedAt = null;
  }
  if (patch.done !== undefined) {
    next.done = patch.done;
    next.completedAt = patch.done ? prev.completedAt ?? at : null;
    if (!patch.done) next.lastRemindedAt = null;
  }
  list[index] = next;
  if (!saveTodos(list)) return null;
  return { ...next };
}

function removeTodo(id: string): number {
  const list = readTodoRecords();
  const next = list.filter((t) => t.id !== id);
  if (next.length === list.length) return 0;
  saveTodos(next);
  return 1;
}

function normalizeNoteTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const title = raw.trim();
  if (Array.from(title).length > NOTE_TITLE_MAX) return null;
  return title === '' ? DEFAULT_NOTE_TITLE : title;
}

function normalizeNoteBody(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  return Array.from(raw).length > NOTE_BODY_MAX ? null : raw;
}

function normalizeNoteCategory(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false };
  const value = raw.trim();
  if (value === '') return { ok: true, value: null };
  return Array.from(value).length > NOTE_CATEGORY_MAX ? { ok: false } : { ok: true, value };
}

function normalizeNoteTodoId(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false };
  const value = raw.trim();
  return value === '' ? { ok: true, value: null } : { ok: true, value };
}

function readNoteRecords(): NoteRecord[] {
  const raw = lsGet(NOTES_KEY);
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { notes?: unknown }).notes)
    ? ((raw as { notes: unknown[] }).notes)
    : [];
  const out: NoteRecord[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(r.id)) continue;
    if (typeof r.title !== 'string' || typeof r.body !== 'string') continue;
    out.push({
      id: r.id,
      title: r.title,
      body: r.body,
      category: typeof r.category === 'string' && r.category !== '' ? r.category : null,
      isPinned: r.isPinned === true,
      isArchived: r.isArchived === true,
      todoId: typeof r.todoId === 'string' && r.todoId !== '' ? r.todoId : null,
      createdAt: typeof r.createdAt === 'number' ? r.createdAt : 0,
      updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : 0,
    });
  }
  return out;
}

function loadNotesList(): NoteRecord[] {
  return readNoteRecords();
}

function saveNotes(list: NoteRecord[]): boolean {
  return lsSet(NOTES_KEY, { version: 1, notes: list });
}

function createNote(input: {
  title: string;
  body: string;
  category: string | null;
  todoId: string | null;
  isPinned: boolean;
}): NoteRecord | null {
  const at = Date.now();
  const note: NoteRecord = {
    id: 'note-' + at.toString(36) + '-' + (++noteSeq).toString(36),
    title: input.title,
    body: input.body,
    category: input.category,
    isPinned: input.isPinned,
    isArchived: false,
    todoId: input.todoId,
    createdAt: at,
    updatedAt: at,
  };
  const list = readNoteRecords();
  list.push(note);
  if (!saveNotes(list)) return null;
  return { ...note };
}

function updateNote(
  id: string,
  patch: Partial<Pick<NoteRecord, 'title' | 'body' | 'category' | 'isPinned' | 'isArchived' | 'todoId'>>,
): NoteRecord | null {
  const list = readNoteRecords();
  const index = list.findIndex((n) => n.id === id);
  if (index < 0) return null;
  const prev = list[index]!;
  const next: NoteRecord = { ...prev, updatedAt: Date.now() };
  if (patch.title !== undefined) next.title = patch.title;
  if (patch.body !== undefined) next.body = patch.body;
  if (patch.category !== undefined) next.category = patch.category;
  if (patch.isPinned !== undefined) next.isPinned = patch.isPinned;
  if (patch.isArchived !== undefined) next.isArchived = patch.isArchived;
  if (patch.todoId !== undefined) next.todoId = patch.todoId;
  list[index] = next;
  if (!saveNotes(list)) return null;
  return { ...next };
}

function removeNote(id: string): number {
  const list = readNoteRecords();
  const next = list.filter((n) => n.id !== id);
  if (next.length === list.length) return 0;
  saveNotes(next);
  return 1;
}

/** 待办没了就把它名下的笔记解绑（笔记本身保留）。 */
function detachNotesFromTodo(todoId: string): void {
  const list = readNoteRecords();
  let changed = false;
  for (const n of list) {
    if (n.todoId === todoId) {
      n.todoId = null;
      changed = true;
    }
  }
  if (changed) saveNotes(list);
}


/* ------------------------------------------------------------ 环境/天气 */

/** 配置里的天气城市：读成品配置 main 的 environmentCity。 */
function readEnvironmentCity(): string | undefined {
  const main = mergedConfig().main;
  const v = main === undefined ? undefined : main.environmentCity;
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}

/** 按钮/配置里的天气城市：用户配置 environmentCity 优先。 */
function environmentCityOf(): string | undefined {
  const raw = readEnvironmentCity();
  return raw === undefined || raw.trim() === '' ? undefined : raw.trim();
}

async function fetchJsonWithTimeout(
  url: string,
  opts: { timeoutMs?: number; label: string },
): Promise<unknown> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), opts.timeoutMs ?? 8000);
  try {
    const res = await realFetch(url, { signal: controller.signal, cache: 'no-store' });
    if (!res.ok) throw new Error(opts.label + ' HTTP ' + res.status);
    return (await res.json()) as unknown;
  } finally {
    window.clearTimeout(timer);
  }
}

const WIND_KPH_BY_LEVEL: readonly number[] = [0.5, 3, 8.5, 15.5, 24.5, 34.5, 44.5, 55.5, 68, 81, 94, 108, 118];
const WIND_LEVEL_BY_NAME: ReadonlyMap<string, number> = new Map([
  ['无风', 0], ['软风', 1], ['轻风', 2], ['微风', 3], ['和风', 4], ['清风', 5], ['强风', 6],
  ['疾风', 7], ['大风', 8], ['烈风', 9], ['狂风', 10], ['暴风', 11], ['飓风', 12],
]);
const WMO_BY_UAPI_ICON: ReadonlyMap<number, number> = new Map([
  [100, 0], [150, 0], [101, 1], [102, 1], [103, 2], [104, 3], [300, 80], [301, 81], [302, 95],
  [303, 95], [304, 96], [305, 61], [309, 61], [306, 63], [314, 63], [307, 65], [308, 65], [310, 65],
  [311, 65], [312, 65], [315, 65], [316, 65], [317, 65], [318, 65], [399, 61], [313, 66], [400, 71],
  [408, 71], [499, 71], [404, 71], [405, 71], [406, 71], [401, 73], [409, 73], [402, 75], [403, 75],
  [410, 75], [407, 85], [500, 45], [501, 45], [509, 45], [514, 45], [515, 45], [502, 45], [511, 45],
  [512, 45], [513, 45], [503, 45], [504, 45], [507, 45], [508, 45],
]);

const UAPI_URL = 'https://uapis.cn/api/v1/misc/weather?extended=true';
const ENV_CACHE_TTL_MS = 10 * 60 * 1000;
let envCache: { value: EnvironmentFacts; at: number } | null = null;
let envInFlight: Promise<EnvironmentFacts> | null = null;

interface WeatherSnapshot {
  city: string;
  summary: string;
  temperatureC: number;
  apparentC: number;
  humidityPercent: number;
  windKph: number;
  code: number;
  observedAt: string;
}

interface EnvironmentFacts {
  region?: string;
  city?: string;
  weather?: WeatherSnapshot;
}

function uapiTextOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}
function uapiNumOf(value: unknown): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  if (typeof value === 'string' && value.trim() === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}
function uapiKphOf(text: string | undefined): number {
  const raw = text?.trim() ?? '';
  if (raw === '') return 0;
  const named = WIND_LEVEL_BY_NAME.get(raw);
  if (named !== undefined) return WIND_KPH_BY_LEVEL[named] ?? 0;
  const range = /(\d+)\s*[-~～至到]\s*(\d+)/.exec(raw);
  if (range !== null) {
    const a = WIND_KPH_BY_LEVEL[Math.min(Math.max(Number(range[1]), 0), 12)] ?? 0;
    const b = WIND_KPH_BY_LEVEL[Math.min(Math.max(Number(range[2]), 0), 12)] ?? 0;
    return (a + b) / 2;
  }
  const single = /(\d+)/.exec(raw);
  return single === null ? 0 : WIND_KPH_BY_LEVEL[Math.min(Math.max(Number(single[1]), 0), 12)] ?? 0;
}
function pad2(v: number): string {
  return String(v).padStart(2, '0');
}
function observedAtOf(raw: unknown, nowMs: number): string {
  const text = typeof raw === 'string' ? raw : '';
  const absolute = /(\d{1,2}):(\d{2})/.exec(text);
  if (absolute !== null) return pad2(Number(absolute[1])) + ':' + absolute[2];
  const relative = /(\d+)\s*分钟前/.exec(text);
  const at = relative === null ? nowMs : nowMs - Number(relative[1]) * 60 * 1000;
  const d = new Date(at);
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

/** UAPI 报文 → 城市与快照；必填缺一个就整份判失败。 */
function uapiToEnvironment(body: Record<string, unknown>, nowMs: number): { region: string; city: string; weather: WeatherSnapshot } | null {
  const city = uapiTextOf(body.city);
  const summary = uapiTextOf(body.weather);
  const temperatureC = uapiNumOf(body.temperature);
  const humidityPercent = uapiNumOf(body.humidity);
  if (city === undefined || summary === undefined || temperatureC === undefined || humidityPercent === undefined) return null;
  const apparentC = uapiNumOf(body.feels_like) ?? temperatureC;
  const windKph = uapiKphOf(uapiTextOf(body.wind_power));
  const code = (() => {
    const icon = uapiNumOf(body.weather_icon);
    return icon === undefined ? 3 : (WMO_BY_UAPI_ICON.get(icon) ?? 3);
  })();
  return {
    region: uapiTextOf(body.province) ?? '',
    city,
    weather: {
      city,
      summary,
      temperatureC,
      apparentC,
      humidityPercent,
      windKph,
      code,
      observedAt: observedAtOf(body.report_time, nowMs),
    },
  };
}

async function fetchUapiEnvironment(city: string): Promise<{ region: string; city: string; weather: WeatherSnapshot } | null> {
  const url = city === '' ? UAPI_URL : UAPI_URL + '&city=' + encodeURIComponent(city);
  try {
    const body = await fetchJsonWithTimeout(url, { label: 'uapis.cn' });
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return null;
    return uapiToEnvironment(body as Record<string, unknown>, Date.now());
  } catch {
    return null;
  }
}

async function locateCityByIp(): Promise<{ region: string; city: string } | null> {
  try {
    const ip = await fetchJsonWithTimeout('https://ipwho.is/', { label: 'ipwho.is', timeoutMs: 6000 });
    if (ip !== null && typeof ip === 'object') {
      const r = ip as Record<string, unknown>;
      if (r.success === true && typeof r.city === 'string' && r.city !== '') {
        return {
          region: typeof r.region === 'string' ? r.region : '',
          city: r.city,
        };
      }
    }
  } catch {
    /* 走下一个源 */
  }
  try {
    const r = await fetchJsonWithTimeout('https://api.ipapi.is/', { label: 'ipapi.is', timeoutMs: 6000 });
    if (r !== null && typeof r === 'object') {
      const loc = (r as Record<string, unknown>).location as Record<string, unknown> | undefined;
      if (loc && typeof loc.city === 'string' && loc.city !== '') {
        return { region: '', city: loc.city };
      }
    }
  } catch {
    /* 忽略 */
  }
  return null;
}

/** Open-Meteo：按城市名取当前温度、湿度、风速与 WMO 码。 */
async function queryWeatherByCity(city: string): Promise<WeatherSnapshot | null> {
  let latitude: number | undefined;
  let longitude: number | undefined;
  let resolvedCity = city;
  try {
    const geo = await fetchJsonWithTimeout(
      'https://geocoding-api.open-meteo.com/v1/search?count=1&language=zh&format=json&name=' + encodeURIComponent(city),
      { label: 'geocoding-api.open-meteo.com', timeoutMs: 6000 },
    );
    const results = geo !== null && typeof geo === 'object' ? ((geo as Record<string, unknown>).results as unknown[]) : undefined;
    const first = Array.isArray(results) && results.length > 0 ? (results[0] as Record<string, unknown>) : undefined;
    if (first !== undefined) {
      latitude = typeof first.latitude === 'number' ? first.latitude : undefined;
      longitude = typeof first.longitude === 'number' ? first.longitude : undefined;
      if (typeof first.name === 'string' && first.name !== '') resolvedCity = first.name;
    }
  } catch {
    /* 忽略，下面按城市 URL 外的直取失败 */
  }
  if (latitude === undefined || longitude === undefined) return null;
  try {
    const meteo = await fetchJsonWithTimeout(
      'https://api.open-meteo.com/v1/forecast?latitude=' +
        latitude +
        '&longitude=' +
        longitude +
        '&current=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m,weather_code&timezone=auto',
      { label: 'api.open-meteo.com', timeoutMs: 6000 },
    );
    const current = meteo !== null && typeof meteo === 'object' ? (meteo as Record<string, unknown>).current : undefined;
    if (current === null || typeof current !== 'object') return null;
    const c = current as Record<string, unknown>;
    const temperatureC = typeof c.temperature_2m === 'number' ? c.temperature_2m : undefined;
    if (temperatureC === undefined) return null;
    const now = Date.now();
    return {
      city: resolvedCity,
      summary: wmoTextOf(typeof c.weather_code === 'number' ? c.weather_code : 0),
      temperatureC,
      apparentC: typeof c.apparent_temperature === 'number' ? c.apparent_temperature : temperatureC,
      humidityPercent: typeof c.relative_humidity_2m === 'number' ? c.relative_humidity_2m : 0,
      windKph: typeof c.wind_speed_10m === 'number' ? c.wind_speed_10m : 0,
      code: typeof c.weather_code === 'number' ? c.weather_code : 0,
      observedAt: pad2(new Date(now).getHours()) + ':' + pad2(new Date(now).getMinutes()),
    };
  } catch {
    return null;
  }
}

function wmoTextOf(code: number): string {
  if (code === 0) return '晴';
  if (code === 1) return '晴间多云';
  if (code === 2) return '多云';
  if (code === 3) return '阴';
  if (code === 45 || code === 48) return '雾';
  if (code >= 51 && code <= 57) return '毛毛雨';
  if (code >= 61 && code <= 67) return '雨';
  if (code >= 71 && code <= 77) return '雪';
  if (code >= 80 && code <= 82) return '阵雨';
  if (code >= 85 && code <= 86) return '阵雪';
  if (code >= 95 && code <= 99) return '雷雨';
  return '未知';
}

/** 最近一次原生天气查询的失败原因（供 /environment 回给调用方）。 */
let nativeEnvironmentReason = '';

/**
 * 原生天气（唯一数据源）：调 Kotlin WeatherClient 拿同一份 facts。
 *
 * 开关 weatherEnabled 与城市 weatherCity 都在 Kotlin 侧读 ui-settings.json 的 flags，
 * 所以设置页与气泡的开关、城市永远一致；未开启时 Kotlin 返回 ok:false，这里回 null。
 */
async function nativeEnvironment(opts: { fresh: boolean; byIp: boolean }): Promise<EnvironmentFacts | null> {
  nativeEnvironmentReason = '';
  const api = (window as unknown as { DshNative?: { weatherQueryJson?: (city: string, fresh: boolean) => string } }).DshNative;
  if (!api || typeof api.weatherQueryJson !== 'function') {
    // 非 Android（无原生桥）：退回本文件的旧实现，保持 web/desktop 行为。
    return currentEnvironment({ fresh: opts.fresh, ...(opts.byIp ? { city: '' } : {}) });
  }
  let raw = '';
  try {
    // 桥参数只能传字符串：'\u0000' = 用设置里的城市（= 不覆盖），空串 = 按出口 IP 定位。
    raw = String(api.weatherQueryJson(opts.byIp ? '' : '\u0000', opts.fresh) || '');
  } catch (e) {
    nativeEnvironmentReason = '天气查询失败：' + String(e);
    return null;
  }
  if (raw.trim() === '') {
    nativeEnvironmentReason = '天气查询无响应';
    return null;
  }
  try {
    const o = JSON.parse(raw) as {
      ok?: unknown;
      reason?: unknown;
      region?: unknown;
      city?: unknown;
      weather?: unknown;
    };
    if (o.ok !== true) {
      nativeEnvironmentReason = typeof o.reason === 'string' && o.reason !== '' ? o.reason : '天气查询失败';
      return null;
    }
    const facts: EnvironmentFacts = {};
    if (typeof o.region === 'string' && o.region !== '') facts.region = o.region;
    if (typeof o.city === 'string' && o.city !== '') facts.city = o.city;
    if (o.weather !== undefined && o.weather !== null && typeof o.weather === 'object') {
      facts.weather = o.weather as WeatherSnapshot;
    }
    return facts;
  } catch (e) {
    nativeEnvironmentReason = '天气数据解析失败：' + String(e);
    return null;
  }
}

/** 查一次此刻的环境；两条链路都失败返回空对象，不抛。 */
async function computeEnvironment(opts: { fresh?: boolean; city?: string }): Promise<EnvironmentFacts> {
  const city = (opts.city ?? environmentCityOf() ?? '').trim();
  try {
    const uapi = await fetchUapiEnvironment(city);
    if (uapi !== null) {
      return {
        ...(uapi.region === '' ? {} : { region: uapi.region }),
        city: uapi.city,
        weather: uapi.weather,
      };
    }
    if (city !== '') {
      const weather = await queryWeatherByCity(city);
      return weather === null ? { city } : { city: weather.city, weather };
    }
    const located = await locateCityByIp();
    if (located === null) return {};
    const weather = await queryWeatherByCity(located.city);
    return {
      ...(located.region === '' ? {} : { region: located.region }),
      city: located.city,
      ...(weather === null ? {} : { weather }),
    };
  } catch {
    return {};
  }
}

async function currentEnvironment(opts: { fresh?: boolean; city?: string } = {}): Promise<EnvironmentFacts> {
  const fresh = opts.fresh === true;
  if (!fresh && envCache !== null && Date.now() - envCache.at < ENV_CACHE_TTL_MS) return envCache.value;
  if (envInFlight !== null) return envInFlight;
  const pending = computeEnvironment(opts)
    .then((value) => {
      if (value.city !== undefined) envCache = { value, at: Date.now() };
      return value;
    })
    .finally(() => {
      envInFlight = null;
    });
  envInFlight = pending;
  return pending;
}

/* ------------------------------------------------------------- 播放回执表 */

/** 渲染端允许上报的状态（accepted 是宿主受理态，渲染端不许写）。 */
const REPORTABLE_STATUSES = ['playing', 'ended', 'failed', 'cancelled'] as const;
type ReportableStatus = (typeof REPORTABLE_STATUSES)[number];
type PlaybackStatus = 'accepted' | ReportableStatus;
/** 终态记录保留时长（ms）。 */
const PLAYBACK_KEEP_MS = 60 * 1000;
/** `?timeout=` 上限（ms）。 */
const MAX_PLAYBACK_WAIT_MS = 10 * 1000;

/** 一次点播的记录（`GET /playback/<id>` 的响应体即它的浅拷贝 + `matched`）。 */
interface PlaybackRecord {
  playbackId: string;
  petId: string;
  name: string;
  status: PlaybackStatus;
  createdAt: number;
  updatedAt: number;
  endedAt?: number;
  reason?: string;
}

interface PlaybackWaiter {
  wait: Set<string>;
  onWake: (record: PlaybackRecord, matched: boolean) => void;
  record: PlaybackRecord;
  timer: number | undefined;
}

const playbackRecords = new Map<string, PlaybackRecord>();
const playbackWaiters = new Map<string, Set<PlaybackWaiter>>();
/** 每只宠物当前未终态的那一场；新点播受理时把上一场标成 cancelled/superseded。 */
const playbackActiveByPet = new Map<string, string>();
let playbackSeq = 0;

const isTerminalPlayback = (s: string): boolean =>
  s === 'ended' || s === 'failed' || s === 'cancelled';
const isPlaybackStatus = (s: string): boolean =>
  s === 'accepted' || (REPORTABLE_STATUSES as readonly string[]).includes(s);
const isReportablePlayback = (s: string): boolean =>
  (REPORTABLE_STATUSES as readonly string[]).includes(s);

/** 清理过期终态记录（惰性调用）；清理前先叫醒还在等它的人，不留下永远等不到的悬挂等待者。 */
function sweepPlayback(nowMs: number = Date.now()): void {
  for (const [playbackId, record] of playbackRecords) {
    if (!isTerminalPlayback(record.status)) continue;
    if (nowMs - record.updatedAt < PLAYBACK_KEEP_MS) continue;
    const set = playbackWaiters.get(playbackId);
    if (set) {
      for (const waiter of [...set]) {
        dropPlaybackWaiter(playbackId, waiter);
        waiter.onWake(waiter.record, false);
      }
    }
    playbackRecords.delete(playbackId);
  }
}

/** 受理一次点播：建 accepted 记录，并把该宠物上一场非终态记录标成 cancelled/superseded。 */
function createPlayback(petId: string, name: string): PlaybackRecord {
  sweepPlayback();
  const prev = playbackActiveByPet.get(petId);
  if (prev !== undefined) finishPlayback(prev, 'cancelled', 'superseded');
  const now = Date.now();
  const record: PlaybackRecord = {
    playbackId: 'pb-' + now.toString(36) + '-' + (++playbackSeq).toString(36),
    petId,
    name,
    status: 'accepted',
    createdAt: now,
    updatedAt: now,
  };
  playbackRecords.set(record.playbackId, record);
  playbackActiveByPet.set(petId, record.playbackId);
  return record;
}

/** 写入播放状态：仅终态清除活跃记录，等待者唤醒也只在这里发生。 */
function finishPlayback(playbackId: string, status: PlaybackStatus, reason?: string): void {
  const record = playbackRecords.get(playbackId);
  if (!record) return;
  record.status = status;
  record.updatedAt = Date.now();
  if (status === 'ended') record.endedAt = record.updatedAt;
  if (reason !== undefined) record.reason = reason;
  if (isTerminalPlayback(status) && playbackActiveByPet.get(record.petId) === playbackId) {
    playbackActiveByPet.delete(record.petId);
  }
  const set = playbackWaiters.get(playbackId);
  if (!set) return;
  for (const waiter of [...set]) {
    if (!waiter.wait.has(status)) continue; // 没在等这个状态：继续挂着
    dropPlaybackWaiter(playbackId, waiter);
    waiter.onWake(waiter.record, true);
  }
}

/** 渲染端上报一次状态；终态不可再变，同状态重复上报按幂等处理。 */
function reportPlayback(playbackId: string, status: unknown, reason?: unknown): 'ok' | 'ignored' | 'unknown' | 'invalid' {
  sweepPlayback();
  const record = playbackRecords.get(playbackId);
  if (!record) return 'unknown';
  const next = typeof status === 'string' ? status : '';
  if (!isReportablePlayback(next)) return 'invalid';
  if (isTerminalPlayback(record.status) || record.status === next) return 'ignored';
  const why = typeof reason === 'string' && reason !== '' ? reason : undefined;
  finishPlayback(playbackId, next as PlaybackStatus, why);
  return 'ok';
}

/** 摘掉一个等待者（清定时器 + 从集合移除 + 空集合回收）。 */
function dropPlaybackWaiter(playbackId: string, waiter: PlaybackWaiter): void {
  if (waiter.timer !== undefined) {
    clearTimeout(waiter.timer);
    waiter.timer = undefined;
  }
  const set = playbackWaiters.get(playbackId);
  if (!set) return;
  set.delete(waiter);
  if (set.size === 0) playbackWaiters.delete(playbackId);
}

/** 挂起一个等待者；返回取消函数，编号不存在时返回 undefined。 */
function waitPlaybackRecord(
  playbackId: string,
  wait: readonly string[],
  timeoutMs: number,
  onWake: (record: PlaybackRecord, matched: boolean) => void,
): (() => void) | undefined {
  sweepPlayback();
  const record = playbackRecords.get(playbackId);
  if (!record) return undefined;
  const waiter: PlaybackWaiter = {
    wait: new Set(wait),
    onWake,
    record,
    timer: undefined,
  };
  let set = playbackWaiters.get(playbackId);
  if (!set) {
    set = new Set();
    playbackWaiters.set(playbackId, set);
  }
  set.add(waiter);
  waiter.timer = window.setTimeout(() => {
    dropPlaybackWaiter(playbackId, waiter);
    waiter.onWake(waiter.record, false);
  }, Math.max(0, timeoutMs));
  return () => dropPlaybackWaiter(playbackId, waiter);
}

/** `?wait=&timeout=` 的解析结论。 */
function parseWaitQuery(
  waitRaw: string | null,
  timeoutRaw: string | null,
):
  | { kind: 'none' }
  | { kind: 'ok'; wait: PlaybackStatus[]; timeoutMs: number }
  | { kind: 'error'; error: string } {
  if (waitRaw === null && timeoutRaw === null) return { kind: 'none' };
  if (waitRaw === null || timeoutRaw === null) {
    return { kind: 'error', error: 'wait and timeout must be used together' };
  }
  const wait = waitRaw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
  const bad = wait.find((s) => !isPlaybackStatus(s));
  if (wait.length === 0 || bad !== undefined) {
    return { kind: 'error', error: `invalid wait status: ${bad ?? waitRaw}` };
  }
  if (!/^\d+$/.test(timeoutRaw)) {
    return { kind: 'error', error: `invalid timeout (expect 0..${MAX_PLAYBACK_WAIT_MS})` };
  }
  const timeoutMs = Number(timeoutRaw);
  if (!Number.isFinite(timeoutMs) || timeoutMs > MAX_PLAYBACK_WAIT_MS) {
    return { kind: 'error', error: `invalid timeout (expect 0..${MAX_PLAYBACK_WAIT_MS})` };
  }
  return { kind: 'ok', wait: wait as PlaybackStatus[], timeoutMs };
}

/* ------------------------------------------------------------------ 睡觉 */

/**
 * 睡觉（host 半侧内存态）：与占用锁同一层——「这只宠物此刻不归日常流程管」的会话状态，
 * 重启即空、不进配置。三段动画名由宿主挑好写进 pets.<id>.sleep，渲染端只照此播。
 * 不负责渲染：播放与时机由前端执行（视频播完只有它知道）。
 * 必须始终成立：进睡时三段名字一起写定；醒来只清状态，不留半套。
 */
type SleepSetNames = { start: string; loop: string; end: string };

/** petId → 本次睡觉挑中的那套名字。 */
const sleepSets = new Map<string, SleepSetNames>();

/** 文案池收窄：非数组、非字符串项一律丢弃。 */
function textPool(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string' && x !== '') : [];
}

/** 条目级睡觉文案（配置已校验；空池 = 没配，调用方据此不弹）。 */
function sleepTextsOf(conf: Record<string, unknown>): { start: string[]; end: string[]; refuse: string[] } {
  return {
    start: textPool(conf.sleepStartTexts),
    end: textPool(conf.sleepEndTexts),
    refuse: textPool(conf.sleepRefuseTexts),
  };
}

/** 从池里随机挑一句；空池返回 undefined。 */
function pickSleepText(pool: readonly string[]): string | undefined {
  return pool.length > 0 ? pool[Math.floor(Math.random() * pool.length)] : undefined;
}

/**
 * 从成品 animations.sleep 里挑一套：外层整套随机，三段各自在候选数组里随机挑一个。
 * 三段必须来自同一套（否则蹲着入睡、趴着醒来），所以整轮挑选只有一次随机数决定套。
 */
function pickSleepNames(animations: unknown): SleepSetNames | null {
  const conf = animations && typeof animations === 'object' ? (animations as Record<string, unknown>) : {};
  const sets = Array.isArray(conf.sleep) ? conf.sleep : [];
  const usable: SleepSetNames[] = [];
  for (const set of sets) {
    if (!set || typeof set !== 'object') continue;
    const entry = set as Record<string, unknown>;
    const start = textPool(entry.start);
    const loop = textPool(entry.loop);
    const end = textPool(entry.end);
    if (!start.length || !loop.length || !end.length) continue;
    usable.push({
      start: start[Math.floor(Math.random() * start.length)],
      loop: loop[Math.floor(Math.random() * loop.length)],
      end: end[Math.floor(Math.random() * end.length)],
    });
  }
  if (!usable.length) return null;
  return usable[Math.floor(Math.random() * usable.length)];
}

/** 这只宠物此刻是否在睡。 */
function isSleeping(petId: string): boolean {
  return sleepSets.has(petId);
}

/** 本次睡觉挑中的那套名字；没睡时 null。 */
function sleepSetOf(petId: string): SleepSetNames | null {
  return sleepSets.get(petId) ?? null;
}

/** 进睡。已经在睡时保持原套、不重写叶子；返回这次是否真的进入了睡觉状态。 */
function enterSleep(petId: string, set: SleepSetNames): boolean {
  if (sleepSets.has(petId)) return false;
  sleepSets.set(petId, set);
  writePet(petId, 'sleep', { sleeping: true, ...set });
  return true;
}

/** 醒来。返回这次是否真的从睡眠状态退出（没在睡 = 幂等空操作）。 */
function wakeSleep(petId: string): boolean {
  if (!sleepSets.delete(petId)) return false;
  writePet(petId, 'sleep', { sleeping: false });
  return true;
}

/** 当前是否被占用锁冻结（与渲染端同口径：expiresAt 已过 = 没锁）。 */
function isLocked(petId: string): boolean {
  const leaf = pets[petId]?.lock?.data as { locked?: unknown; expiresAt?: unknown } | undefined;
  if (!leaf || leaf.locked !== true) return false;
  return typeof leaf.expiresAt === 'number' && leaf.expiresAt > Date.now();
}

/**
 * 睡觉闸门（手动触发与第三方调用共用）：在睡 → 弹一句拒绝台词并返回 true（调用方据此拒绝）；
 * 否则返回 false。持锁时让路：取锁时已经把宠物叫醒，这里只兑底竞态。
 * 拒绝台词写进 say 且 anim: false——睡觉期间不换动画，只弹气泡。
 */
function sleepBlocked(petId: string): boolean {
  if (!isSleeping(petId)) return false;
  if (isLocked(petId)) return false;
  const text = pickSleepText(sleepTextsOf(petEntry(petId)).refuse);
  if (text !== undefined) writePet(petId, 'say', { text, anim: false });
  return true;
}

/* -------------------------------------------------------------------- LLM */

let llmSeq = 0;
const llmPending = new Map<string, (json: string) => void>();

declare global {
  interface Window {
    __dshLlmResult?: (id: string, json: string) => void;
  }
}

window.__dshLlmResult = (id: string, json: string): void => {
  const cb = llmPending.get(id);
  if (cb) {
    llmPending.delete(id);
    cb(json);
  }
};

type LlmReply = { ok: true; text: string } | { ok: false; reason: string; message?: string };

/** 调模型（经 Kotlin OkHttp）：失败返回结构化原因，绝不伪造文本 */
function callLlm(payload: Record<string, unknown>): Promise<LlmReply> {
  return new Promise<LlmReply>((resolve) => {
    const id = 'llm-' + ++llmSeq;
    llmPending.set(id, (json: string) => {
      try {
        resolve(JSON.parse(json) as LlmReply);
      } catch {
        resolve({ ok: false, reason: 'fetch-error', message: '模型响应不可解析' });
      }
    });
    const reqId = native.llm(JSON.stringify(payload));
    // Kotlin 返回真实请求号时以它为准（异步回调的键）
    if (reqId && reqId !== id) {
      const cb = llmPending.get(id);
      if (cb) {
        llmPending.delete(id);
        llmPending.set(reqId, cb);
      }
    }
    setTimeout(() => {
      if (llmPending.has(id) || llmPending.has(reqId)) {
        llmPending.delete(id);
        llmPending.delete(reqId);
        resolve({ ok: false, reason: 'fetch-error', message: '模型调用超时' });
      }
    }, 120000);
  });
}

function aiSettings(): { enabled: boolean; provider: string; baseUrl: string; model: string; maxTokens: number } {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(native.readAiSettings() || '{}') as Record<string, unknown>;
  } catch {
    raw = {};
  }
  return {
    // 开关是「关闭 AI」用的：只要接口地址与模型名都填了就当作启用（用户忘了打开开关不应当变成「点了没反应」）
    enabled:
      raw.enabled === true ||
      (typeof raw.baseUrl === 'string' &&
        raw.baseUrl.trim() !== '' &&
        typeof raw.model === 'string' &&
        raw.model.trim() !== ''),
    provider: typeof raw.provider === 'string' ? raw.provider : 'openai-compatible',
    baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : '',
    model: typeof raw.model === 'string' ? raw.model : '',
    maxTokens: typeof raw.maxTokens === 'number' ? raw.maxTokens : 1024,
  };
}

/* ---------------------------------------------------------------- 时间背景 */

/** 精简版时间背景（原 host/time-context.ts 的等价语义：日期/星期/时段/工作日或周末） */
function timeContext(): string {
  const d = new Date();
  const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
  const h = d.getHours();
  const period = h < 6 ? '凌晨' : h < 11 ? '上午' : h < 13 ? '中午' : h < 18 ? '下午' : h < 23 ? '晚上' : '深夜';
  const weekend = d.getDay() === 0 || d.getDay() === 6;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `当前时间：${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${week} ${period} ${pad(h)}:${pad(d.getMinutes())}（${weekend ? '周末' : '工作日'}）`;
}

/* ------------------------------------------------------------------ 记忆 */

type Msg = { role: 'user' | 'assistant'; content: string };
type Memory = Record<string, Msg[]>;

function loadMemory(): Memory {
  try {
    const raw = native.readMemory();
    if (!raw.trim()) return {};
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' ? (v as Memory) : {};
  } catch {
    return {};
  }
}

function saveMemory(mem: Memory): void {
  native.writeMemory(JSON.stringify(mem));
}

/* ---------------------------------------------------------------- 碎碎念 */

function petEntry(petId: string): Record<string, unknown> {
  const main = mergedConfig().main;
  const list = currentPets();
  const hit = list.find((p) => p.id === petId);
  return { ...main, ...(hit ?? {}) };
}

function personaOf(petId: string): string {
  const entry = petEntry(petId);
  const base = typeof entry.whisperPrompt === 'string' ? entry.whisperPrompt : '';
  const name = typeof entry.name === 'string' ? entry.name : petId;
  return base + '\n你的名字是“' + name + '”。\n' + timeContext();
}

const memesOf = (): Record<string, string> => {
  const m = mergedConfig().main.memes;
  return m && typeof m === 'object' ? (m as Record<string, string>) : {};
};

function pickMeme(): string | undefined {
  const keys = Object.keys(memesOf());
  if (keys.length === 0) return undefined;
  return keys[Math.floor(Math.random() * keys.length)];
}

async function generateWhisper(petId: string): Promise<LlmReply & { image?: string }> {
  const cfg = petEntry(petId);
  const ai = aiSettings();
  if (!ai.enabled) return { ok: false, reason: 'provider-missing', message: '未启用 AI（设置页填写接口与密钥）' };
  const imageOn = cfg.whisperImageEnabled !== false;
  const image = imageOn ? pickMeme() : undefined;
  const memeDesc = image ? memesOf()[image] : undefined;
  const userMsg =
    (image && memeDesc ? '（这次会配一张表情包：' + memeDesc + '，请配合这张图说一句）\n' : '') +
    '现在随口碎碎念一句。';
  const r = await callLlm({
    kind: 'whisper',
    system: personaOf(petId),
    messages: [{ role: 'user', content: userMsg }],
    maxTokens: ai.maxTokens,
  });
  if (!r.ok) return r;
  return { ok: true, text: r.text, image };
}

async function generateChat(petId: string, text: string): Promise<LlmReply & { image?: string }> {
  const ai = aiSettings();
  if (!ai.enabled) return { ok: false, reason: 'provider-missing', message: '未启用 AI（设置页填写接口与密钥）' };
  const cfg = petEntry(petId);
  const rounds = typeof cfg.chatMemoryRounds === 'number' ? cfg.chatMemoryRounds : 5;
  const mem = loadMemory();
  const hist = mem[petId] ?? [];
  const context = rounds > 0 ? hist.slice(-rounds * 2) : [];
  const imageOn = cfg.chatImageEnabled !== false;
  const limit = typeof cfg.chatImageLimit === 'number' ? cfg.chatImageLimit : 10;
  const all = Object.entries(memesOf());
  const pick = limit === 0 ? all : all.slice(0, limit);
  const memeList = imageOn && pick.length > 0 ? pick.map(([k, v]) => k + '：' + v).join('\n') : '';
  const system =
    personaOf(petId) +
    (memeList
      ? '\n如果需要配一张表情包，请在回复末尾单独加一行 [[IMG:图片名]]，图片名只能从下面清单里选一个，不需要配图就不要写这一行：\n' +
        memeList
      : '');
  const r = await callLlm({
    kind: 'chat',
    system,
    messages: [...context, { role: 'user', content: text }],
    maxTokens: ai.maxTokens,
  });
  if (!r.ok) return r;
  let reply = r.text;
  let image: string | undefined;
  const m = /\[\[IMG:([^\]]+)\]\]/.exec(reply);
  if (m && memesOf()[m[1].trim()] !== undefined) {
    image = m[1].trim();
    reply = reply.replace(m[0], '').trim();
  }
  mem[petId] = [...hist, { role: 'user', content: text }, { role: 'assistant', content: reply }];
  saveMemory(mem);
  return { ok: true, text: reply, image };
}

/* ------------------------------------------------------------- 定时碎碎念 */

let whisperTimer: ReturnType<typeof setInterval> | null = null;

function startWhisperLoop(): void {
  if (whisperTimer !== null) clearInterval(whisperTimer);
  whisperTimer = setInterval(() => {
    void (async () => {
      const ai = aiSettings();
      if (!ai.enabled) return;
      const sec = ((): number => {
        const ev = mergedConfig().main.eventsRefreshSec as Record<string, number> | undefined;
        const v = ev?.whisper;
        return typeof v === 'number' && v > 0 ? v : 300;
      })();
      // 用 1s 心跳累计，避免配置改后要重启
      elapsed += 1;
      if (elapsed < sec) return;
      elapsed = 0;
      for (const p of currentPets()) {
        const id = typeof p.id === 'string' ? p.id : '';
        if (!id || p.whisperEnabled !== true) continue;
        // 睡觉：不生成也不补（与占用锁同一口径，醒来的下一拍立刻补一句）
        if (isSleeping(id)) continue;
        const r = await generateWhisper(id);
        if (r.ok) writePet(id, 'say', r.image ? { text: r.text, image: r.image } : { text: r.text });
        else console.warn('[dsh-pet] 碎碎念失败 reason=' + r.reason + (r.message ? ' ' + r.message : ''));
      }
    })();
  }, 1000);
}

let elapsed = 0;

/**
 * 梦话周期：只对正在睡的宠物，按各自条目的 eventsRefreshSec.sleepTalk 排。
 * 与碎碎念同一个形态（固定拍 + 逐宠物比对 lastAt）。
 */
const SLEEP_TALK_DEFAULT_SEC = 60;
const sleepTalkLastAt = new Map<string, number>();
let sleepTalkTimer: ReturnType<typeof setInterval> | null = null;

function sleepTalkPeriodSec(conf: Record<string, unknown>): number {
  const table = conf.eventsRefreshSec as Record<string, unknown> | undefined;
  const v = table?.sleepTalk;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : SLEEP_TALK_DEFAULT_SEC;
}

/** 生成并写一句梦话：只用人设，不配图、不念、不换动画（say 显式 anim: false）。 */
async function publishSleepTalk(petId: string): Promise<boolean> {
  const ai = aiSettings();
  if (!ai.enabled) return false;
  const r = await callLlm({
    kind: 'whisper',
    system: personaOf(petId),
    messages: [{ role: 'user', content: SLEEP_TALK_INSTRUCTION }],
    maxTokens: ai.maxTokens,
  });
  if (!r.ok) return false;
  writePet(petId, 'say', { text: r.text, anim: false });
  return true;
}

function startSleepTalkLoop(): void {
  if (sleepTalkTimer !== null) clearInterval(sleepTalkTimer);
  sleepTalkTimer = setInterval(() => {
    void (async () => {
      const now = Date.now();
      for (const petId of [...sleepSets.keys()]) {
        const entry = petEntry(petId);
        if (entry.whisperEnabled !== true) continue;
        const sec = sleepTalkPeriodSec(entry);
        if (now - (sleepTalkLastAt.get(petId) ?? 0) < sec * 1000) continue;
        sleepTalkLastAt.set(petId, now);
        await publishSleepTalk(petId);
      }
    })();
  }, 1000);
}


/* ------------------------------------------------------------ 触摸层跟随 */

/**
 * 触摸层命中选择器：整页只有这三类元素真的吃指针（其余全是 pointer-events:none）。
 *
 * 为什么不再按「宠物实况 + size×9/16」推算：命中区（HIT_BOX）只占舞台的 37.5%×79%，
 * 按舞台算会多出一大圈死区——圈内的点击被触摸层吃掉、下层应用收不到，表现就是
 * 「点哪都没反应」；触摸层窗口比命中区大多少，宠物旁边就废掉多少。
 * 直接读 DOM 实测包围盒，命中区与窗口 1:1。
 */
const TOUCH_HIT_SELECTORS = [
  '.dsh-pet-hit',
  '.dsh-pet-menu-column',
  '.dsh-pet-chat',
  // 待办/笔记面板气泡：本身就是可交互面板（内部有按钮/输入框），必须上报触摸窗口，
  // 否则 Android 原生触摸层不会覆盖它们，点击会穿透到桌面。
  '.dsh-pet-note-bubble.is-on',
  '.dsh-pet-todo-bubble.is-on',
  '.dsh-pet-bubble.is-clickable',
];
/** 上报节流（ms）：60fps 每帧一次 updateViewLayout 会把 WindowManager 压垮，整机点按发飘 */
const TOUCH_SYNC_MS = 60;
/** 心跳间隔（ms）：Kotlin 看门狗 6 秒收不到上报就会把触摸层收回 1×1 */
const TOUCH_HEARTBEAT_MS = 2000;
/** 命中块上限：与 Kotlin 侧 PetService.MAX_TOUCH_LAYERS 保持一致 */
const TOUCH_MAX_LAYERS = 8;
/** 上一次上报的归一化矩形列表（去重：内容没变就不过桥） */
let lastTouchKey = '';
/** 上一次真正过桥的时刻（心跳用：矩形没变也至少每 2 秒上报一次） */
let lastPushAt = 0;
let lastTouchAt = 0;

/**
 * 把命中元素的包围盒上报给 Kotlin 移动触摸层窗口。
 *
 * **坐标口径 = 视口归一化比例（0..1）**，不是 px：JS 侧只有 CSS px（受 devicePixelRatio /
 * viewport 缩放影响），Kotlin 侧只有设备 px，两边各自换算必然漂移（此前正是这里错位，
 * 窗口落在宠物旁边，于是点不中）。归一化后由 Kotlin 乘真实屏幕尺寸，永远对齐。
 */
function syncTouchLayer(): void {
  const now = Date.now();
  if (now - lastTouchAt < TOUCH_SYNC_MS) return;
  lastTouchAt = now;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (!(vw > 0) || !(vh > 0)) return;
  // 逐个元素实测包围盒，**只统计真正可见可点的**：
  //  · display:none / 已脱离布局 → getClientRects() 为空
  //  · visibility:hidden / pointer-events:none → 根本不收指针
  //  · opacity≈0（淡出但还没卸载的菜单/气泡）→ 屏幕上根本没东西
  // 曾经只判断 width/height > 0，结果「淡出后仍留在 DOM 里」的菜单列把并集撑到近半屏，
  // 那圈空白全变成点不动的死区（用户反馈的「桌面无法操作」）。
  // 逐元素收集**独立矩形**（不再求并集）。每个矩形在宿主对应一个独立触摸窗口，
  // 元素之间的空白永远不会落进任何窗口——这是「退到桌面点不动其它 App」的
  // 结构性修复：旧版把多元素并集当一块上报，并集会横跨整屏。
  const rects: { x: number; y: number; w: number; h: number }[] = [];
  for (const sel of TOUCH_HIT_SELECTORS) {
    const nodes = document.querySelectorAll(sel);
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      if (!isReallyInteractive(el)) continue;
      const r = el.getBoundingClientRect();
      // **必须与视口求交**。有些面板关闭时不是 display:none，而是被 transform 挪到屏幕外
      // （left = -9999 之类）：width 依然 > 0，直接上报就会得到一条横跨全屏的窄带死区。
      const l = Math.max(0, r.left);
      const t = Math.max(0, r.top);
      const rr = Math.min(vw, r.right);
      const bb = Math.min(vh, r.bottom);
      const cw = rr - l;
      const ch = bb - t;
      if (!(cw > 0) || !(ch > 0)) continue;
      // 单块保险丝：单元素超过视口 90% 说明量测异常（隐藏面板未过滤 / transform 拉满），
      // 宁可这一块点不到，也不能让它吃掉桌面。
      if ((cw / vw) * (ch / vh) > 0.9) {
        console.warn('[dsh-pet] 命中块异常过大，跳过 ' + sel + ' ' + cw + 'x' + ch);
        continue;
      }
      rects.push({ x: l, y: t, w: cw, h: ch });
    }
  }
  // 选择器顺序保证宠物本体排在前面，截断时优先保留宠物
  if (rects.length > TOUCH_MAX_LAYERS) rects.length = TOUCH_MAX_LAYERS;
  pushTouchRects(rects);
}

/** 元素此刻是否真的能接收指针（隐藏/透明/不吃事件的一律排除） */
function isReallyInteractive(el: Element): boolean {
  if (el.getClientRects().length === 0) return false;
  const cs = window.getComputedStyle(el);
  if (cs.display === 'none' || cs.visibility === 'hidden') return false;
  if (cs.pointerEvents === 'none') return false;
  const op = parseFloat(cs.opacity);
  if (Number.isFinite(op) && op < 0.05) return false;
  return true;
}
/** 去重后过桥（归一化，4 位小数 ≈ 0.1px 级）：数组形式，一块一个触摸窗口 */
function pushTouchRects(rects: { x: number; y: number; w: number; h: number }[]): void {
  const now = Date.now();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (!(vw > 0) || !(vh > 0)) return;
  const r4 = (v: number): number => Math.round(v * 10000) / 10000;
  const norm = rects.map((r) => ({
    x: r4(r.x / vw),
    y: r4(r.y / vh),
    w: r4(r.w / vw),
    h: r4(r.h / vh),
  }));
  const key = JSON.stringify(norm);
  // 心跳：矩形没变也每 2 秒强制过一次桥。Kotlin 侧有「6 秒没收到上报就把触摸层收回 1×1」
  // 的看门狗（防退后台后 rAF 冻结、窗口停在旧位置锁死桌面），没有心跳会被误判成停摆。
  if (key === lastTouchKey && now - lastPushAt < TOUCH_HEARTBEAT_MS) return;
  lastPushAt = now;
  lastTouchKey = key;
  const api = window.DshNative;
  if (api && typeof api.applyTouchLayersJson === 'function') {
    try {
      api.applyTouchLayersJson(key);
      return;
    } catch (e) {
      console.warn('[dsh-pet] applyTouchLayersJson 失败，退化为单块上报: ' + String(e));
    }
  }
  // 兼容旧宿主（v1.0.5 及以前只有单块接口）：退化为并集上报
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of norm) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  if (!Number.isFinite(minX)) {
    native.syncTouchLayer(0, 0, 0, 0);
    return;
  }
  native.syncTouchLayer(minX, minY, maxX - minX, maxY - minY);
}
function startPoseLoop(): void {
  const tick = (): void => {
    syncTouchLayer();
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  // rAF 在应用退到后台后会被系统冻结，命中区就再也不上报了。补一条定时器：
  // 冻结期间仍能（以较慢节奏）继续上报，两者都走 TOUCH_SYNC_MS 节流，不会加倍开销。
  window.setInterval(syncTouchLayer, 500);
}

/* ------------------------------------------------------------ 输入焦点 */
/**
 * 渲染窗口平时是 FLAG_NOT_FOCUSABLE（不抢桌面焦点，否则会顶掉桌面/其它 App 的
 * 输入法状态），代价是 WebView 里的 <input> 点了也拿不到焦点、软键盘永远不弹。
 *
 * 这里把「现在有输入框聚焦」这件事告诉原生：原生临时切到可聚焦 + requestFocus +
 * showSoftInput；失焦后恢复 NOT_FOCUSABLE。桌宠要能聊天，这一环必须有。
 */
window.addEventListener('focusin', (e) => {
  const t = e.target as HTMLElement | null;
  if (t === null) return;
  if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) {
    native.setFocusMode(true);
  }
});
window.addEventListener('focusout', () => {
  // 失焦后可能立刻聚焦到另一个输入框，延一拍再判断当前活动元素
  window.setTimeout(() => {
    const a = document.activeElement as HTMLElement | null;
    if (a === null) {
      native.setFocusMode(false);
      return;
    }
    if (a.tagName !== 'INPUT' && a.tagName !== 'TEXTAREA' && !a.isContentEditable) {
      native.setFocusMode(false);
    }
  }, 80);
});

/* --------------------------------------------------------------- 端点实现 */

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

function q(url: URL, key: string): string {
  return url.searchParams.get(key) ?? '';
}

function readBody(init?: RequestInit): Record<string, unknown> {
  const b = init?.body;
  if (typeof b !== 'string' || b === '') return {};
  try {
    const v = JSON.parse(b) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** 睡觉期间要拒绝的端点（打扰类）。语义与上游 routes/index.ts 的 sleepGated 同一口径。 */
function sleepGated(rest: string, method: string): boolean {
  if (rest === '/chat' && method === 'POST') return true;
  if (rest === '/todos') return method === 'POST' || method === 'DELETE';
  if (rest === '/notes') return method === 'POST' || method === 'DELETE';
  return (
    rest === '/anim' ||
    rest === '/whisper' ||
    rest === '/balance' ||
    rest === '/broadcast' ||
    rest === '/bubble/clear' ||
    rest === '/menu/click' ||
    rest === '/voice' ||
    rest === '/environment'
  );
}

async function handleApi(url: URL, init?: RequestInit): Promise<Response> {
  const p = matchApi(url.pathname);
  if (p === null) return json({ ok: false, reason: 'not-found' }, 404);
  const method = (init?.method ?? 'GET').toUpperCase();

  // 睡觉闸门：只列「打扰类」端点——刻意用白名单而不是黑名单，新增端点默认放行，
  // 不会因为忘了排除而把维护动作（改显示位置、重载配置）或拖拽链路（/position、/throw）一起锁死；
  // 反过来，漏列一个打扰端点只是它还能用，不会造成「宠物叫不醒」。
  if (sleepGated(p, method)) {
    const gatedPet = q(url, 'pet') || 'main';
    if (sleepBlocked(gatedPet)) return json({ ok: false, reason: 'sleeping', message: '桌宠正在睡觉，先叫醒它' }, 200);
  }

  // ---- 读状态 ----
  if (p === '/state' && method === 'GET') {
    const since = q(url, 'since');
    const timeout = q(url, 'timeout');
    if (since !== '' && timeout !== '') {
      const sinceNum = Number(since);
      const timeoutNum = Number(timeout);
      if (Number.isFinite(sinceNum) && Number.isFinite(timeoutNum)) {
        await waitForChange(sinceNum, timeoutNum);
      }
    }
    return json(snapshot());
  }
  if (p === '/config' && method === 'GET') {
    if (!configLoaded) await loadConfigs();
    return json(mergedConfig());
  }
  if (p === '/config/meta' && method === 'GET') {
    return json({
      configPath: 'main-config.jsonc（应用私有目录）',
      dataDir: '应用私有目录 /dsh-pet',
      profile: 'android',
    });
  }
  if (p === '/models' && method === 'GET') {
    const ai = aiSettings();
    return json({
      providers: [
        {
          provider: ai.provider,
          models: ai.model ? [{ id: ai.model, name: ai.model }] : [],
        },
      ],
    });
  }
  if (p === '/chat' && method === 'GET') {
    const petId = q(url, 'pet') || 'main';
    const mem = loadMemory();
    return json({ pet: petId, messages: mem[petId] ?? [] });
  }
  if (p === '/pose' && method === 'GET') {
    const petId = q(url, 'pet') || 'main';
    const pose = readPose(petId);
    return pose ? json({ ok: true, ...pose }) : json({ ok: false, reason: 'not-visible' });
  }

  // ---- 说话 ----
  if (p === '/whisper' && method === 'POST') {
    const petId = q(url, 'pet') || 'main';
    // 立即回执：先把「在想了」打在气泡上，不要让用户面对一个没反应的宠物猜半天
    writePet(petId, 'say', { text: '……' });
    const r = await generateWhisper(petId);
    if (!r.ok) {
      // 失败也必须可见（原项目只写 console.warn，手机上看不到日志）
      const why = r.reason === 'provider-missing' ? '未填接口或密钥' : r.message || r.reason;
      writePet(petId, 'say', { text: '（碎碎念失败：' + why + '）' });
      return json({ ok: false, reason: r.reason, message: r.message }, 200);
    }
    writePet(petId, 'say', r.image ? { text: r.text, image: r.image } : { text: r.text });
    return json({ ok: true, text: r.text, ...(r.image ? { image: r.image } : {}) });
  }
  if (p === '/chat' && method === 'POST') {
    const petId = q(url, 'pet') || 'main';
    const text = typeof readBody(init).text === 'string' ? String(readBody(init).text) : '';
    if (!text) return json({ ok: false, reason: 'bad-request', message: '缺少 text' }, 400);
    const r = await generateChat(petId, text);
    if (!r.ok) {
      const why = r.reason === 'provider-missing' ? '未填接口或密钥' : r.message || r.reason;
      writePet(petId, 'say', { text: '（回复失败：' + why + '）' });
      return json({ ok: false, reason: r.reason, message: r.message }, 200);
    }
    writePet(petId, 'say', r.image ? { text: r.text, image: r.image } : { text: r.text });
    return json({ ok: true, text: r.text, ...(r.image ? { image: r.image } : {}) });
  }
  if (p === '/broadcast' && method === 'POST') {
    const petId = q(url, 'pet') || 'main';
    const body = readBody(init);
    const text = typeof body.text === 'string' ? body.text : '';
    if (!text) return json({ ok: false, reason: 'bad-request' }, 400);
    const data: Record<string, unknown> = { text };
    if (typeof body.image === 'string') data.image = body.image;
    if (typeof body.url === 'string') data.url = body.url;
    if (typeof body.duration === 'number') data.duration = body.duration;
    if (typeof body.anim === 'boolean') data.anim = body.anim;
    writePet(petId, 'say', data);
    return json({ ok: true });
  }
  if (p === '/bubble/clear' && method === 'POST') {
    const petId = q(url, 'pet') || 'main';
    writePet(petId, 'say', { clear: true });
    return json({ ok: true });
  }
  if (p === '/balance' && method === 'POST') {
    // Android 端没有 DSH 的凭据体系：按 standalone 的同一口径**显式降级**，不伪造数字
    writeSection('balance', {
      provider: 'dsh',
      ok: false,
      reason: 'unsupported',
      message: '安卓端未接入 DSH 凭据，余额不可用',
      manual: true,
    });
    return json({ ok: true });
  }

  // ---- 动作 ----
  if (p === '/anim' && method === 'POST') {
    const petId = q(url, 'pet') || 'main';
    const body = readBody(init);
    const data: Record<string, unknown> = {};
    if (typeof body.name === 'string' && body.name) data.name = body.name;
    if (typeof body.url === 'string' && body.url) data.url = body.url;
    if (data.name === undefined && data.url === undefined) return json({ ok: false, reason: 'bad-request' }, 400);
    if (body.facing === 'left' || body.facing === 'right') data.facing = body.facing;
    const playbackId = createPlayback(petId, typeof data.name === 'string' ? data.name : String(data.url ?? '')).playbackId;
    data.playbackId = playbackId;
    writePet(petId, 'anim', data);
    return json({ ok: true, playbackId });
  }
  if (p.startsWith('/playback/') && p.endsWith('/report') && method === 'POST') {
    const repId = decodeURIComponent(p.slice('/playback/'.length, -'/report'.length));
    const rb = readBody(init);
    const outcome = reportPlayback(repId, rb.status, rb.reason);
    if (outcome === 'unknown') return json({ ok: false, reason: 'unknown-playback', message: 'unknown playback' }, 200);
    if (outcome === 'invalid') return json({ ok: false, reason: 'bad-request', message: 'invalid status' }, 200);
    return json({ ok: true });
  }
  if (p.startsWith('/playback/') && method === 'GET' && !p.endsWith('/report')) {
    const m = /^\/playback\/([^/]+)$/.exec(p);
    if (!m) return json({ ok: false, reason: 'bad-request', message: 'invalid status' }, 400);
    const playbackId = decodeURIComponent(m[1] ?? '');
    const record = playbackRecords.get(playbackId);
    if (!record) return json({ ok: false, error: 'unknown playback', reason: 'unknown-playback', message: 'unknown playback' }, 200);
    const parsed = parseWaitQuery(url.searchParams.get('wait'), url.searchParams.get('timeout'));
    if (parsed.kind === 'error') return json({ ok: false, reason: 'bad-request', message: parsed.error }, 400);
    if (parsed.kind === 'none') return json({ ...record, matched: false });
    if (parsed.wait.includes(record.status)) return json({ ...record, matched: true });
    return await new Promise<Response>((resolveWait) => {
      let settled = false;
      const settle = (result: Response): void => {
        if (settled) return;
        settled = true;
        resolveWait(result);
      };
      const cancel = waitPlaybackRecord(playbackId, parsed.wait, parsed.timeoutMs, (r, matched) => {
        settle(json({ ...r, matched }));
      });
      if (cancel === undefined) {
        settle(json({ ok: false, error: 'unknown playback', reason: 'unknown-playback', message: 'unknown playback' }, 200));
        return;
      }
      if (init?.signal !== undefined && init.signal !== null) {
        const onAbort = (): void => {
          cancel();
          settle(json({ ok: false, reason: 'aborted' }, 200));
        };
        if (init.signal.aborted) {
          onAbort();
          return;
        }
        init.signal.addEventListener('abort', onAbort, { once: true } as AddEventListenerOptions);
      }
    });
  }

  // ---- 待办 / 笔记：全局数据（不分宠物），带 ?pet= 时归睡眠闸门管 ----
  if (p === '/todos' && method === 'GET') {
    const counts = new Map<string, number>();
    for (const n of loadNotesList()) {
      if (n.todoId !== null) counts.set(n.todoId, (counts.get(n.todoId) ?? 0) + 1);
    }
    const list = loadTodosList().map((todo) => ({ ...todo, noteCount: counts.get(todo.id) ?? 0 }));
    return json({ ok: true, todos: list });
  }
  if (p === '/todos' && method === 'POST') {
    const raw = readBody(init);
    const text = normalizeTodoText(raw.text);
    if (text === null) return json({ ok: false, reason: 'bad-request', message: 'text 必须是非空字符串，最多 200 个字符' }, 200);
    const due = normalizeTodoDueAt(raw.dueAt);
    if (!due.ok) return json({ ok: false, reason: 'bad-request', message: 'dueAt 必须是毫秒时间戳或 null' }, 200);
    const todo = createTodo(text, due.value);
    if (todo === null) return json({ ok: false, reason: 'internal-error', message: 'dsh-pet: 待办读写失败' }, 200);
    return json({ ok: true, todo });
  }
  if (p.startsWith('/todos/') && (method === 'PATCH' || method === 'DELETE')) {
    const id = decodeURIComponent(p.slice('/todos/'.length));
    if (id === '' || id.includes('/')) return json({ ok: false, reason: 'bad-request', message: 'todo id 不合法' }, 200);
    if (method === 'PATCH') {
      const raw = readBody(init);
      const patch: { text?: string; dueAt?: number | null; done?: boolean } = {};
      if (Object.prototype.hasOwnProperty.call(raw, 'text')) {
        const text = normalizeTodoText(raw.text);
        if (text === null) return json({ ok: false, reason: 'bad-request', message: 'text / dueAt / done 至少一个字段不合法' }, 200);
        patch.text = text;
      }
      if (Object.prototype.hasOwnProperty.call(raw, 'dueAt')) {
        const due = normalizeTodoDueAt(raw.dueAt);
        if (!due.ok) return json({ ok: false, reason: 'bad-request', message: 'text / dueAt / done 至少一个字段不合法' }, 200);
        patch.dueAt = due.value;
      }
      if (Object.prototype.hasOwnProperty.call(raw, 'done')) {
        if (typeof raw.done !== 'boolean') return json({ ok: false, reason: 'bad-request', message: 'text / dueAt / done 至少一个字段不合法' }, 200);
        patch.done = raw.done;
      }
      if (Object.keys(patch).length === 0) return json({ ok: false, reason: 'bad-request', message: '没有可更新的字段' }, 200);
      const todo = updateTodo(id, patch);
      if (todo === null) return json({ ok: false, reason: 'todo-not-found', message: '没有这条待办' }, 200);
      return json({ ok: true, todo });
    }
    const removed = removeTodo(id);
    detachNotesFromTodo(id);
    return json({ ok: true, removed });
  }

  if (p === '/notes' && method === 'GET') {
    return json({ ok: true, notes: loadNotesList() });
  }
  if (p === '/notes' && method === 'POST') {
    const raw = readBody(init);
    const title = Object.prototype.hasOwnProperty.call(raw, 'title') ? normalizeNoteTitle(raw.title) : DEFAULT_NOTE_TITLE;
    if (title === null) return json({ ok: false, reason: 'bad-request', message: 'title 必须是不超过 100 个字符的字符串' }, 200);
    const body = Object.prototype.hasOwnProperty.call(raw, 'body') ? normalizeNoteBody(raw.body) : '';
    if (body === null) return json({ ok: false, reason: 'bad-request', message: 'body 必须是不超过 5000 个字符的字符串' }, 200);
    const category = normalizeNoteCategory(raw.category);
    if (!category.ok) return json({ ok: false, reason: 'bad-request', message: 'category 必须是不超过 32 个字符的字符串或 null' }, 200);
    const todoId = normalizeNoteTodoId(raw.todoId);
    if (!todoId.ok) return json({ ok: false, reason: 'bad-request', message: 'todoId 必须是字符串或 null' }, 200);
    if (todoId.value !== null && !loadTodosList().some((t) => t.id === todoId.value)) {
      return json({ ok: false, reason: 'bad-request', message: 'todoId 指向的待办不存在' }, 200);
    }
    if (Object.prototype.hasOwnProperty.call(raw, 'isPinned') && typeof raw.isPinned !== 'boolean') {
      return json({ ok: false, reason: 'bad-request', message: 'isPinned 必须是布尔值' }, 200);
    }
    const note = createNote({
      title,
      body,
      category: category.value,
      todoId: todoId.value,
      isPinned: raw.isPinned === true,
    });
    if (note === null) return json({ ok: false, reason: 'internal-error', message: 'dsh-pet: 笔记读写失败' }, 200);
    return json({ ok: true, note });
  }
  if (p.startsWith('/notes/') && (method === 'PATCH' || method === 'DELETE')) {
    const id = decodeURIComponent(p.slice('/notes/'.length));
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return json({ ok: false, reason: 'bad-request', message: 'note id 不合法' }, 200);
    if (method === 'PATCH') {
      const raw = readBody(init);
      const patch: {
        title?: string;
        body?: string;
        category?: string | null;
        isPinned?: boolean;
        isArchived?: boolean;
        todoId?: string | null;
      } = {};
      if (Object.prototype.hasOwnProperty.call(raw, 'title')) {
        const t = normalizeNoteTitle(raw.title);
        if (t === null) return json({ ok: false, reason: 'bad-request', message: '至少一个字段不合法' }, 200);
        patch.title = t;
      }
      if (Object.prototype.hasOwnProperty.call(raw, 'body')) {
        const b = normalizeNoteBody(raw.body);
        if (b === null) return json({ ok: false, reason: 'bad-request', message: '至少一个字段不合法' }, 200);
        patch.body = b;
      }
      if (Object.prototype.hasOwnProperty.call(raw, 'category')) {
        const c = normalizeNoteCategory(raw.category);
        if (!c.ok) return json({ ok: false, reason: 'bad-request', message: '至少一个字段不合法' }, 200);
        patch.category = c.value;
      }
      if (Object.prototype.hasOwnProperty.call(raw, 'isPinned')) {
        if (typeof raw.isPinned !== 'boolean') return json({ ok: false, reason: 'bad-request', message: '至少一个字段不合法' }, 200);
        patch.isPinned = raw.isPinned;
      }
      if (Object.prototype.hasOwnProperty.call(raw, 'isArchived')) {
        if (typeof raw.isArchived !== 'boolean') return json({ ok: false, reason: 'bad-request', message: '至少一个字段不合法' }, 200);
        patch.isArchived = raw.isArchived;
      }
      if (Object.prototype.hasOwnProperty.call(raw, 'todoId')) {
        const t = normalizeNoteTodoId(raw.todoId);
        if (!t.ok) return json({ ok: false, reason: 'bad-request', message: '至少一个字段不合法' }, 200);
        patch.todoId = t.value;
      }
      if (Object.keys(patch).length === 0) return json({ ok: false, reason: 'bad-request', message: '没有可更新的字段' }, 200);
      if (patch.todoId !== undefined && patch.todoId !== null && !loadTodosList().some((t) => t.id === patch.todoId)) {
        return json({ ok: false, reason: 'bad-request', message: 'todoId 指向的待办不存在' }, 200);
      }
      const note = updateNote(id, patch);
      if (note === null) return json({ ok: false, reason: 'note-not-found', message: '没有这篇笔记' }, 200);
      return json({ ok: true, note });
    }
    return json({ ok: true, removed: removeNote(id) });
  }

  // ---- 其余端点 ----
  if (p === '/balance/providers' && method === 'GET') {
    return json({ ok: true, providers: [] });
  }
  if (p === '/voice/speak' && method === 'POST') {
    return json({ ok: false, reason: 'unsupported', message: '安卓端未接入语音合成（TTS）' }, 200);
  }
  if (p === '/voice/hear' && method === 'POST') {
    return json({ ok: false, reason: 'unsupported', message: '安卓端暂不支持语音输入（WebView 无麦克风录音链路）' }, 200);
  }
  if (p === '/voice/hear-providers' && method === 'GET') {
    return json({ ok: true, providers: [] });
  }
  if (p === '/reveal' && method === 'POST') {
    return json({ ok: true, revealed: false, reason: 'unsupported' });
  }
  if (p === '/focus-browser' && method === 'POST') {
    return json({ ok: true });
  }
  if (p === '/environment' && method === 'POST') {
    const petId = q(url, 'pet').trim();
    const fresh = url.searchParams.get('fresh') === '1';
    const byIp = url.searchParams.get('ip') === '1';
    // Android：天气只有一份实现（原生 WeatherClient），开关与城市也都在那一份里。
    // 不再用本文件里的 currentEnvironment（那是另一套数据源与开关，会与设置页对不上）。
    const facts = await nativeEnvironment({ fresh, byIp });
    if (facts === null) {
      // 未开启 / 查询失败：不写 env 叶子（否则气泡会弹一个空天气）
      return json({ ok: false, reason: nativeEnvironmentReason }, 200);
    }
    const body: Record<string, unknown> = { ok: true };
    if (facts.region !== undefined) body.region = facts.region;
    if (facts.city !== undefined) body.city = facts.city;
    if (facts.weather !== undefined) body.weather = facts.weather;
    if (petId === '') return json(body);
    writeSection('env', {
      ...(facts.region !== undefined ? { region: facts.region } : {}),
      ...(facts.city !== undefined ? { city: facts.city } : {}),
      ...(facts.weather !== undefined ? { weather: facts.weather } : {}),
      petId,
      ts: Date.now(),
    });
    return json({ ...body, petId });
  }

  if (p === '/pose/report' && method === 'POST') {
    return json({ ok: true });
  }
  if (p === '/position' && method === 'POST') {
    const petId = q(url, 'pet') || 'main';
    const body = readBody(init);
    const x = Number(body.x);
    const y = Number(body.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return json({ ok: false, reason: 'bad-request' }, 400);
    const mode = body.mode === 'instant' || body.mode === 'spring' || body.mode === 'line' ? body.mode : 'spring';
    const cx = Math.min(1, Math.max(0, x));
    const cy = Math.min(1, Math.max(0, y));
    const data: Record<string, unknown> = { x: cx, y: cy, mode };
    if (mode === 'line') data.duration = typeof body.duration === 'number' ? body.duration : 600;
    writePet(petId, 'position', data);
    return json({ ok: true, x: cx, y: cy });
  }
  if (p === '/throw' && method === 'POST') {
    const petId = q(url, 'pet') || 'main';
    const body = readBody(init);
    const angle = Number(body.angle ?? 0);
    const power = Number(body.power ?? 1);
    if (!Number.isFinite(angle) || !Number.isFinite(power) || power <= 0) {
      return json({ ok: false, reason: 'bad-request' }, 400);
    }
    writePet(petId, 'throw', { angle, power });
    return json({ ok: true });
  }
  if (p === '/lock' && method === 'POST') {
    const petId = q(url, 'pet') || 'main';
    const lockId = 'lk-' + ++counter;
    const expiresAt = Date.now() + 30000;
    writePet(petId, 'lock', { locked: true, expiresAt });
    // 取锁就把睡着的宠物叫醒：否则它会带着睡姿被指挥
    wakeSleep(petId);
    return json({ ok: true, lockId, expiresAt });
  }
  if (p === '/lock/release' && method === 'POST') {
    const petId = q(url, 'pet') || 'main';
    writePet(petId, 'lock', { locked: false });
    return json({ ok: true });
  }

  // ---- 睡觉 ----
  if (p === '/sleep' && method === 'POST') {
    const petId = q(url, 'pet') || 'main';
    const entry = petEntry(petId);
    // 锁在睡之前：锁 = 第三方接管，占用期间不允许再睡下
    if (isLocked(petId)) return json({ ok: false, reason: 'locked', message: '这只桌宠正被占用，不能睡觉' }, 200);
    const names = pickSleepNames(entry.animations);
    if (names === null) {
      return json({ ok: false, reason: 'no-sleep-animations', message: '这只宠物没有配置睡觉动画（animations.sleep）' }, 200);
    }
    const changed = enterSleep(petId, names);
    // 入睡台词只在真的进入睡眠时弹一次（幂等重复调用不该重复说话）
    if (changed) {
      const text = pickSleepText(sleepTextsOf(entry).start);
      if (text !== undefined) writePet(petId, 'say', { text, anim: false });
    }
    const active = sleepSetOf(petId) ?? names;
    return json({ ok: true, sleeping: true, changed, start: active.start, loop: active.loop, end: active.end });
  }
  if (p === '/wake' && method === 'POST') {
    const petId = q(url, 'pet') || 'main';
    const entry = petEntry(petId);
    const changed = wakeSleep(petId);
    const text = pickSleepText(sleepTextsOf(entry).end);
    if (text !== undefined) writePet(petId, 'say', { text, anim: false });
    return json({ ok: true, sleeping: false, changed });
  }

  // ---- 配置 ----
  if (p === '/pet-display' && method === 'POST') {
    const body = readBody(init);
    const id = typeof body.id === 'string' ? body.id : '';
    const display = body.display;
    if (!id || (display !== 'web' && display !== 'desktop' && display !== 'both' && display !== 'none')) {
      return json({ ok: false, reason: 'bad-request' }, 400);
    }
    const next = { ...userConfig };
    const petsArr = Array.isArray(next.pets) ? (next.pets as Array<Record<string, unknown>>) : [];
    const list = petsArr.length > 0 ? petsArr : currentPets().map((x) => ({ ...x }));
    const hit = list.find((x) => x.id === id);
    if (!hit) return json({ ok: false, reason: 'not-found' }, 404);
    hit.display = display;
    next.pets = list;
    userConfig = next;
    native.writeUserConfig(JSON.stringify(next, null, 2));
    writeSection('config', {});
    return json(mergedConfig());
  }
  if (p === '/config' && method === 'PUT') {
    const body = readBody(init);
    userConfig = { ...userConfig, ...body };
    native.writeUserConfig(JSON.stringify(userConfig, null, 2));
    writeSection('config', {});
    return json(mergedConfig());
  }
  if (p === '/config' && method === 'POST') {
    userConfig = {};
    native.writeUserConfig('');
    writeSection('config', {});
    return json(mergedConfig());
  }
  if (p === '/reload') {
    reloadUserConfig();
    writeSection('config', {});
    return json({ ok: true });
  }

  // ---- 菜单 ----
  if (p === '/menu/item' && method === 'POST') {
    return json({ ok: true });
  }
  if (p === '/menu/item' && method === 'DELETE') {
    return json({ ok: true, removed: 0 });
  }
  if (p === '/menu/events') {
    return json({});
  }
  if (p === '/menu/click' && method === 'POST') {
    return json({ ok: true });
  }

  // ---- 工作状态 ----
  if (p === '/work-status' && method === 'POST') {
    const body = readBody(init);
    writeSection('workStatus', { state: body.state ?? null, task: body.task ?? null });
    return json({ ok: true });
  }
  if (p === '/work-status' && method === 'DELETE') {
    writeSection('workStatus', { state: null, task: null });
    return new Response(null, { status: 204 });
  }

  // ---- 素材：转发到本地目录（video 走 blob，必须经 fetch） ----
  if (p.startsWith('/thumb/')) {
    const rest = p.slice('/thumb/'.length);
    const slash = rest.indexOf('/');
    const file = decodeURIComponent(slash >= 0 ? rest.slice(slash + 1) : rest);
    return realFetch('webm/' + encodeURIComponent(file), { cache: 'default' });
  }
  if (p.startsWith('/sound/')) {
    const file = decodeURIComponent(p.slice('/sound/'.length));
    return realFetch('sound/' + encodeURIComponent(file), { cache: 'default' });
  }

  return json({ ok: false, reason: 'not-found' }, 404);
}

/* ------------------------------------------------------------- fetch 拦截 */

const realFetch = window.fetch.bind(window);

function installFetch(): void {
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let url: URL;
    try {
      url = new URL(raw, location.href);
    } catch {
      return realFetch(input as RequestInfo, init);
    }
    const rest = matchApi(url.pathname);
    if (rest === null) return realFetch(input as RequestInfo, init);
    try {
      return await handleApi(url, init);
    } catch (e) {
      console.error('[dsh-pet] 宿主路由失败：' + (e instanceof Error ? e.message : String(e)));
      return json({ ok: false, reason: 'internal' }, 500);
    }
  };
}

/**
 * 指针探针（诊断用，只记前 12 次）：确认触摸是否真的进到 WebView、落在哪个元素上、
 * 以及 JS 侧的视口口径（innerWidth / dpr）。日志走 logcat（tag=dsh-pet），
 * 用于核对「触摸层窗口位置」与「DOM 命中区」是否重合。
 */
function installPointerProbe(): void {
  let n = 0;
  const one = (kind: string) => (e: Event): void => {
    if (n >= 12) return;
    n++;
    const t = e.target as HTMLElement | null;
    const cls =
      t && typeof t.className === 'string' && t.className !== '' ? t.className : String(t?.nodeName ?? '?');
    const m = e as MouseEvent;
    native.log(
      '[probe] ' +
        kind +
        ' target=' +
        cls +
        ' xy=' +
        Math.round(m.clientX ?? -1) +
        ',' +
        Math.round(m.clientY ?? -1) +
        ' vw=' +
        window.innerWidth +
        ' vh=' +
        window.innerHeight +
        ' dpr=' +
        window.devicePixelRatio,
    );
  };
  document.addEventListener('pointerdown', one('pointerdown'), true);
  document.addEventListener('click', one('click'), true);
}
/* ------------------------------------------------------------------ 启动 */
export async function startHost(): Promise<void> {
  installFetch();
  await loadConfigs();
  // 首拉基线由渲染层负责；这里只保证配置与定时任务就绪
  writeSection('notify', {});
  startWhisperLoop();
  startSleepTalkLoop();
  startPoseLoop();
  installPointerProbe();
  applyUiPrefs();
  // 设置页改动后回到页面时重读用户配置
  window.addEventListener('focus', () => {
    reloadUserConfig();
    applyUiPrefs();
  });
  native.log('host started, pets=' + currentPets().length);
}

/** 供原生设置页保存后主动刷新（Kotlin 调 evaluateJavascript） */
declare global {
  interface Window {
    __dshReloadConfig?: () => void;
    /** 点击台词（原生侧点击回执里调） */
    __dshSaying?: (petId: string) => void;
    /** 通知栏「归位」：遍历调用所有已注册的归位回调（每只 PetCard 一份）。 */
    __dshPetHome?: () => void;
    /** 通知栏「大小」：按 delta 增减 sizeRatio（0.40~1.60）并落盘 + 触发渲染层重拉。 */
    __dshPetSize?: (delta: number) => void;
    /** 原生天气结果 → 桌宠 env 气泡（唯一天气气泡；payload 与 EnvState 同形）。 */
    __dshPetEnv?: (json: string) => void;
  }
}
window.__dshReloadConfig = (): void => {
  reloadUserConfig();
  applyUiPrefs();
  writeSection('config', {});
};
/** 点击台词：从台词库里随机弹一句（原生侧在点击回执里调） */
window.__dshSaying = (petId: string): void => sayRandom(petId === '' ? 'main' : petId);
/** 归位：遍历所有已注册的 PetCard 归位回调（与右键菜单「回到初始位置」同一逻辑）。 */
window.__dshPetHome = (): void => {
  for (const cb of petBridge.homeCallbacks) {
    try {
      cb();
    } catch (e) {
      console.warn('[dsh-pet] 归位回调异常：' + (e instanceof Error ? e.message : String(e)));
    }
  }
};
/**
 * 原生天气结果 → 桌宠 env 气泡。
 *
 * 原生侧（设置页「立即查询」、长按菜单）取完数直接调这里，不再自己画一份原生气泡：
 * 天气气泡只有这一个（JS 的 env 气泡），数据只有一份（WeatherClient）。
 */
window.__dshPetEnv = (json: string): void => {
  try {
    const d = JSON.parse(json) as Record<string, unknown>;
    const petId = typeof d.petId === 'string' && d.petId !== '' ? d.petId : 'main';
    const data: Record<string, unknown> = { petId, ts: Date.now() };
    if (typeof d.region === 'string' && d.region !== '') data.region = d.region;
    if (typeof d.city === 'string' && d.city !== '') data.city = d.city;
    if (d.weather !== undefined && d.weather !== null && typeof d.weather === 'object') {
      data.weather = d.weather;
    }
    writeSection('env', data);
  } catch (e) {
    console.warn('[dsh-pet] __dshPetEnv 解析失败：' + (e instanceof Error ? e.message : String(e)));
  }
};

/** 大小调节：delta 为归一化比例增量（如 +0.05 / -0.05），结果夹取到 0.40~1.60 后落盘并刷新渲染层。 */
window.__dshPetSize = (delta: number): void => {
  const ui = uiSettings();
  // 参数两种形态（与线上 bundle 同一口径）：落在 [0.35, 1.65] 区间内按「目标比例」解（通知栏进度条
  // 直接设档位），否则按「增量」解（通知栏 +/- 按钮）。夹取区间为 0.40~1.60。
  const ev = Number.isFinite(delta) ? delta : 0;
  const absolute = ev >= 0.35 && ev <= 1.65;
  const next = Math.min(
    PET_RATIO_MAX,
    Math.max(PET_RATIO_MIN, Math.round((absolute ? ev : ui.sizeRatio + ev) * 1000) / 1000),
  );
  if (next === ui.sizeRatio) return;
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(native.readUiSettings() || '{}') as Record<string, unknown>;
  } catch {
    raw = {};
  }
  raw.sizeRatio = next;
  const ok = native.writeUiSettings(JSON.stringify(raw));
  if (!ok) {
    console.warn('[dsh-pet] 大小调节落盘失败');
    return;
  }
  // 触发渲染层重拉配置（与设置页保存后 reloadConfig 同路）
  writeSection('config', {});
};
