# 上游更新核查：0.4.14 → 0.4.15

核查日期：2027-01-01（北京时间）。

> 本文记录同步前的核查。获同意后的实际落地范围与验证结果见 [同步记录](upstream-sync-0.4.15.md)。

范围：核对上游 GitHub Release、标签、提交差异、PR 状态，并与 Android 当前实际构建来源逐项比对。本次仅调研和记录，不修改应用代码、不升级依赖、不构建 APK、不提交或发布。

## 1. 版本与比较基线

| 项目 | 核查结果 |
| --- | --- |
| 上游 | [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet) |
| Android 当前版本 | `versionCode 65` / `versionName 2.0.0-re` |
| 当前渲染层基线 | `v0.4.14`，叠加 Android 宿主、触摸、菜单、待办/笔记等适配 |
| 上游基线提交 | `41adc398ee51c7cd966e01f8d97a906c7a363199` |
| 最新正式版本 | [v0.4.15](https://github.com/PC2005-cloud/dsh-pet/releases/tag/v0.4.15)，2026-12-30 发布 |
| 最新版本提交 | `a02a498ca4384c5f71c5aac7039b62c5222c1b8e` |
| main 与最新版本 | 核查时相同，没有额外的未发版提交 |
| 版本差异 | 新增 23 条提交，涉及 152 个文件（包含源码、测试、文档及发布脚本） |

依据：[完整版本差异](https://github.com/PC2005-cloud/dsh-pet/compare/v0.4.14...v0.4.15)、[v0.4.15 与 main](https://github.com/PC2005-cloud/dsh-pet/compare/v0.4.15...main)。

注意：Release 中的 `#475`、`#478`、`#489`、`#491`、`#487`、`#499` 是 Issue 编号，不是已合并 PR 编号；已分别查询 Issue API 确认。不能把 Release 中所有井号编号都当成 PR。

## 2. 0.4.15 的主要内容与 Android 适用性

| 内容 | 上游来源 | Android 结论 |
| --- | --- | --- |
| 后台任务/子代理结束后正确回收工作状态、播放完成动画并补发通知；避免新回合接管后误触发旧收尾 | [Issue #475](https://github.com/PC2005-cloud/dsh-pet/issues/475)、[提交 0ec3f50](https://github.com/PC2005-cloud/dsh-pet/commit/0ec3f50fc0) | 主要依赖 DSH 会话活动、事件和插件通知链；Android 当前没有这条宿主事件链，不直接同步 |
| 桌宠窗口显示任务栏开关，改善 Windows 直播/录屏捕获 | [Issue #478](https://github.com/PC2005-cloud/dsh-pet/issues/478)、[提交 fa90689](https://github.com/PC2005-cloud/dsh-pet/commit/fa90689bdd) | Electron/Windows 功能，不适用现有 Android 悬浮窗 |
| 全局窗口置顶开关 | [Issue #491](https://github.com/PC2005-cloud/dsh-pet/issues/491)、[提交 631968d](https://github.com/PC2005-cloud/dsh-pet/commit/631968d97b) | Electron 窗口层级功能；不能靠同步配置改变 Android 悬浮窗层级 |
| 菜单“指定位置”、G 键选点、带移动动画的二维目标移动 | [Issue #489](https://github.com/PC2005-cloud/dsh-pet/issues/489)、[Web 选点提交 fb82f87](https://github.com/PC2005-cloud/dsh-pet/commit/fb82f874f5)、[移动协议提交 bafed17](https://github.com/PC2005-cloud/dsh-pet/commit/bafed17fbb) | 最值得考虑的新功能，可移植，但需要同步协议与运动链，并适配 Android 全屏选点和取消交互 |
| 对话/碎碎念优先关闭思考；不支持 off 时选模型声明的最低档 | [Issue #487](https://github.com/PC2005-cloud/dsh-pet/issues/487)、[提交 fe17406](https://github.com/PC2005-cloud/dsh-pet/commit/fe17406b80) | 思路有价值，但不能原样同步；Android 直连 OpenAI 兼容接口，没有 DSH 的模型能力查询接口 |
| 可注册的碎碎念生成节点 | [Issue #499](https://github.com/PC2005-cloud/dsh-pet/issues/499)、[提交 4bed669](https://github.com/PC2005-cloud/dsh-pet/commit/4bed66953a) | 面向 DSH 第三方插件注册；Android 当前没有对应插件/记忆服务注册层，暂不引入 |

### Release 正文之外的更新

- **点播状态修复**：仅在播放进入终态后清除活跃记录，见下节优先项。[PR #497](https://github.com/PC2005-cloud/dsh-pet/pull/497)
- **重复移动动画重播保护**：移动动作播放时递增序号，避免同一动作被防重逻辑忽略，见下节。[版本源码差异](https://github.com/PC2005-cloud/dsh-pet/compare/v0.4.14...v0.4.15)
- **DSH 数据备份发现声明**：`package.json` 新增 `dsh.dataDirs`，供 DSH 备份工具发现配置、记忆、笔记等数据；不是 Android 数据备份实现。[Issue #502](https://github.com/PC2005-cloud/dsh-pet/issues/502)、[提交 bc6c080](https://github.com/PC2005-cloud/dsh-pet/commit/bc6c080ff9)
- **无动画 npm 发布通道、缺失动画下载接口及设置卡片**：适合上游 npm 安装分发；Android 当前内置素材，直接同步不能自动缩小 APK，暂不迁移。[发布通道](https://github.com/PC2005-cloud/dsh-pet/commit/3539731a85)、[下载接口](https://github.com/PC2005-cloud/dsh-pet/commit/503344e6a9)、[设置卡片](https://github.com/PC2005-cloud/dsh-pet/commit/ce4afba8d6)
- **Windows/Electron 修复**：独立模式 AI 配置 ACL、非置顶窗口首帧白屏、回调端口不可达时直连宿主，不属于 Android 当前实现。[ACL](https://github.com/PC2005-cloud/dsh-pet/commit/d6fec2d9d4)、[白屏](https://github.com/PC2005-cloud/dsh-pet/commit/40465f833c)、[回调降级](https://github.com/PC2005-cloud/dsh-pet/commit/75834c6593)
- **素材**：本次版本差异中 `assets/` 只有 `config.jsonc` 改动，没有新增/替换动画、图片或音效文件，无需为升级 0.4.15 整批同步素材。
- **依赖**：正式版新增的 `tar` 用于宿主动画下载；不应因此加入 Android WebView bundle。React 19 的 PR 未合并，也不是本次正式版升级要求。

## 3. 建议同步清单

### 优先 1：点播活跃记录清理修复（低风险、明确适用）

- 来源：[PR #497](https://github.com/PC2005-cloud/dsh-pet/pull/497)，2026-12-27 合并；[提交 05f3e3c](https://github.com/PC2005-cloud/dsh-pet/commit/05f3e3cc22)。
- 上游位置：`dsh-pet/src/host/playback/store.ts` 的 `finish()`。
- Android 对应位置：当前实际构建副本 `android/host.ts:1062–1088` 的 `finishPlayback()` / `reportPlayback()`。
- 已确认本地仍是旧逻辑：上报 `playing` 这样的非终态时，也无条件从 `playbackActiveByPet` 删除当前记录。
- 按这条代码路径，后续新点播可能找不到上一场活跃记录，无法将其标记成 `cancelled/superseded`；旧记录及等待回执可能不完整。这里是静态代码确认，不是本轮真机复现。
- 移植范围很小：只在 `ended / failed / cancelled` 等终态清除活跃映射；保留现有 Android 的等待者、过期清理和桥接实现。无需整份替换宿主。

### 优先 2：重复移动动画的重播保护（可独立摘取的小修正）

- 来源：[版本源码差异](https://github.com/PC2005-cloud/dsh-pet/compare/v0.4.14...v0.4.15) 中 `src/client/pet/card/motion.ts` 的局部变更。
- 上游给走位驱动的 `play(name)` 增加 `card.actions.bumpSeq()`，保证连续播放相同名字时也会启动新一轮动画，不会被 `switchTo` 去重而一直等不到 `onFrontReady`。
- 已核对当前本地 `motion.ts:174–177`：仅调用 `setOnce(true)`、`setAnim(name)`，没有递增序号。
- 建议单独吸收这处保护，并验证连续相同移动动作的启动/结束；不必为此先引入选点 UI。未声称当前设备已实际复现卡住。

### 可选功能：长按菜单“指定位置”与带动画移动（中等适配量）

建议保留上游的几何、朝向、视频计时运动实现，但不能只复制菜单项或加一个 DOM 层：

1. 上游新增的 `position-picker.ts` 发出 `/position` 请求，包含 `mode: "line"` 和 `anim: "random"`。
2. Android 当前 `android/host.ts:2112–2124` 只消费 x/y/mode/duration，忽略 anim；必须补齐移动池校验、随机动画解析及 position 叶子协议。
3. 客户端要联动 `shared/state.ts`、`motion-cue` 对应宿主决策、`card/motion.ts`、`motion/walk.ts`、`motion/move-action.ts`、菜单/入口等，而非单独替换一个文件。
4. 上游 `.dsh-pet-pick` 全屏选点层不在 Android `TOUCH_HIT_SELECTORS` 中；现有普通触摸块还会过滤超过屏幕 90% 的大区域。仅加选择器仍不够，需要明确接入临时全屏捕获层的生命周期。
5. 手机上应提供明确的取消入口，不能只依赖桌面的右键/Esc/G 键；选点关闭后必须恢复点击穿透，并保留上一轮“等 UP/CANCEL 再收捕获层”的修复。

### 暂缓：最低思考档位

上游通过 `ctx.llm.resolveModelInfo()` 读取模型声明，再选 off 或最低档；Android 的 `LlmClient.kt:84–90` 直接组装 OpenAI 兼容请求，当前没有发送 reasoning 参数，也没有同等能力元数据。不能统一硬塞 `off` 或 `low`，否则可能让不兼容的服务商返回 400。若未来确有延迟/成本问题，应围绕实际使用的接口单独适配，不把这次检查扩成通用模型能力框架。

## 4. 近期 PR 的真实状态

| PR | 核查时状态 | 判断 |
| --- | --- | --- |
| [#497](https://github.com/PC2005-cloud/dsh-pet/pull/497) 点播活跃记录修复 | 已合并，进入 0.4.15 | 优先同步对应 Android 逻辑 |
| [#511](https://github.com/PC2005-cloud/dsh-pet/pull/511) 看屏幕、气泡消息并入桌宠对话 | Open，未合并 | 后续关注；涉及自动/手动截图和消息归档，不是当前正式版内容，Android 也需要单独处理屏幕捕获授权 |
| [#494](https://github.com/PC2005-cloud/dsh-pet/pull/494) 七段拖拽/悬空/坠落动画链 | Closed，未合并 | 不在 0.4.15；不把其中 7 段动画当成正式版素材同步 |
| [#484](https://github.com/PC2005-cloud/dsh-pet/pull/484) 桌面对话弹窗显示近期历史 | Closed，未合并 | 不在本次正式版；不能当成已接受的上游升级项 |
| [#498](https://github.com/PC2005-cloud/dsh-pet/pull/498) DSH 0.3.0-rc.4 / React 19 兼容升级 | Closed，未合并 | 不因此升级 Android 的 React 依赖 |
| [#492](https://github.com/PC2005-cloud/dsh-pet/pull/492) Windows 全屏时隐藏桌宠 | Closed，未合并 | 不是正式版功能，且针对 Windows |
| [#488](https://github.com/PC2005-cloud/dsh-pet/pull/488)、[#495](https://github.com/PC2005-cloud/dsh-pet/pull/495) 工作状态兜底方案 | 均 Closed，未合并 | 正式版有维护者另行实现的工作状态修复，应以 main 的 0ec3f50 为准，不照搬这两个提案 |
| [#471](https://github.com/PC2005-cloud/dsh-pet/pull/471) 回调端口失败降级 | Closed，未合并 | main 已另有同类修复提交 75834c6；但属于 Electron 宿主，与 Android 无关 |

“Closed，未合并”不代表主分支绝对没有同类修复；本报告同时核对了 main 的实际提交，避免把关闭 PR 与未实现功能简单画等号。

## 5. 同步前必须处理的本地状态

实际正在使用的渲染源码仍位于临时构建副本；`release/dsh-pet-android/renderer` 不是最新副本。本次核对到：

- 当前构建副本与主工程 `app/src/main/assets/dsh-pet.js` 一致：400,765 B，SHA-256 `3597a9c9bfbb884ac3727e67f5fbb34ad80938ea51c144927b42a296a6f7f5d5`。
- `release/dsh-pet-android/app/src/main/assets/dsh-pet.js` 为 399,737 B，SHA-256 `8a1c4cce92bbe84612899c90f536152eaecbb09a895a9383e4a0b468bc5287d0`，与主工程不一致。
- `release` 下的 renderer 源码也落后：菜单 mount、菜单 CSS、Android host 及构建脚本等存在差异。不能从该旧副本直接重建并覆盖当前产物。
- 本次上游修改与 Android 自定义源码直接重叠的文件至少有 `src/client/pet/card/entry.ts`、`card/runtime.ts`、`pet/menu-actions.ts`、`shared/menu/types.ts`，不能整文件覆盖。
- 上一轮的菜单手动滚动、取消菜单后首次拖动、触摸流 CANCEL/延后收层，以及 WebView 路由、附图、待办/笔记触摸区域等 Android 适配都需要保留。

建议顺序：先将实际构建来源备份并对齐到持久化源码树，再同步 #497 和重复移动动画保护；“指定位置”作为独立功能决定是否加入。DSH/Electron 专属配置不盲目搬入 Android，不宣称已完整升级 0.4.15。

## 6. 本轮检查与未执行事项

已完成：GitHub 一手 API 的版本/标签/PR/Issue 状态核查、固定提交的源代码差异审阅、Android 对应实现与 JS 产物指纹比对。

未执行：任何应用代码变更、依赖安装/升级、APK 构建、真机验证、Git 提交/推送或 Release 更新。本文中的可移植性结论是源代码层面的评估，不等于已完成移植或运行验证。
