# 上游 0.4.15 修复精选同步

日期：2027-01-01。Android 版本：`2.0.1-re` / `versionCode 66`。

## 范围

保持 `0.4.14 + Android 适配` 基线，仅同步以下两处上游修复，**不是整包升级到 0.4.15**：

1. [PR #497](https://github.com/PC2005-cloud/dsh-pet/pull/497)：播放状态只有进入 `ended / failed / cancelled` 等终态时，才移除当前活跃记录。移植到 `renderer/android/host.ts` 的 `finishPlayback()`，保留 Android 自己的存储和等待者实现。
2. [0.4.14 → 0.4.15 的运动链修复](https://github.com/PC2005-cloud/dsh-pet/compare/v0.4.14...v0.4.15)：在 `renderer/src/client/pet/card/motion.ts` 的走位播放回调中递增动画序号，确保连续播放同名动作也能启动新一轮播放。

未加入“指定位置”、看屏幕、七段拖拽动画、DSH/Electron 专属功能；未升级依赖或素材。

## 源码归档与对齐

- 同步前完整备份了旧 renderer 源码/产物、实际构建源码，以及涉及的原生文件、版本文件和 JS 资产。
- 主工程备份：`.backup/upstream-sync-20270101T020322.tar.gz`。
- `renderer/src`、`renderer/android` 和构建/类型检查配置已从实际构建副本对齐到持久化源码树。
- 旧树中已不被实际构建使用的三个模块随旧源码完整归档，未将它们混入重构后的模块入口。
- `app/src/main/java/com/dsh/pet/PetService.kt` 和 `SettingsActivity.kt` 已补齐上一轮修复：菜单取消后延迟收回捕获层、触摸流 CANCEL 收尾，以及准确的透明度提示。
- 保留了菜单手动滚动、WebView 路由、待办/笔记命中区域、附图等既有 Android 适配。
- 主工程、发布源码树和 Android 构建树的版本号一致；生成的 JS 也同步到对应资产目录。

## 定向回归检查

新增 `renderer/android/upstream-sync.test.mjs`，直接从当前 TypeScript 源文件加载目标实现，不复制业务逻辑，不为测试新增生产接口：

- `playing` 不清除活跃记录；新点播将旧场标记为 `cancelled/superseded`，且唤醒等待终态的调用方。
- 旧场迟到的 `ended` 不得覆盖取消态或清掉新场；新场结束后正常清理活跃记录。
- 连续播放相同名称的移动动画，即使名称和 once 状态不变，也必须递增动画序号。

在 renderer 目录运行：

```sh
node --test android/upstream-sync.test.mjs
node node_modules/typescript/bin/tsc --noEmit -p tsconfig.android.json
node build.mjs
```

以上检查已通过：定向用例 **2/2**，TypeScript 无错误，两个渲染 bundle 正常生成。

- `dsh-pet.js`：400,792 B。
- SHA-256：`2649c3a02080c94cf0069a2c23a38f742be9fe7c9e6cb4c34d0d281664494860`。
- `baifan.js`：23,776 B，SHA-256 `7faa8d333709fea55a12d0ddd3237a2a1665f045c1e94b6e926e214321ce74cf`，与同步前一致。

本轮未进行真机触摸或动画观感验证；没有执行 Git 提交、推送或 GitHub Release 更新。

## Android 构建与交付

- `:app:assembleDebug --no-daemon`：BUILD SUCCESSFUL（1m 16s）。
- APK：主工程根目录 `DshPet_v2.0.1-re_AD_debug.apk`，72,521,369 B。
- 应用 ID：`com.dsh.pet`；版本：`2.0.1-re` / `66`。
- APK SHA-256：`b4cdfcfdc9542dd0da28ac7f06278420dde7d0285561016de0e4ec3dfd502595`。
- `apksigner verify --verbose --print-certs`：验证通过（APK Signature Scheme v2）。
- 已核对包内 JS 与本轮生成结果完全一致、主工程/发布源码树/构建树资产一致，且菜单滚动 CSS 与上一轮原生触摸修复符号仍在包内。
- 交付 APK 复制后的 SHA-256 与构建产物一致。

以上所需检查已完成；未追加安装或真机运行验证，未执行 Git 推送或 Release 发布。
