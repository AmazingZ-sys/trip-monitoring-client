# 移动端接入说明（二期 Capacitor 方案）

本 Monorepo 已为后期移动端安装包做好架构解耦：

1. **共享业务与接口层 (`packages/shared`)**：所有类型定义、北京时间格式化、Bearer Token 鉴权和 REST Client 均已零 DOM 依赖抽离。
2. **响应式 Web 前端 (`apps/web`)**：已采用移动优先响应式布局与 PWA 清单 (`apps/web/public/manifest.json`)。手机浏览器打开 Vercel 页面即可直接「添加到主屏幕」。
3. **二期封装原生安装包（Android `.apk`/`.aab` & iOS `.ipa`）**：
   - 在 `apps/mobile` 安装 `@capacitor/core`、`@capacitor/cli`、`@capacitor/android`、`@capacitor/ios`、`@capacitor/preferences`、`@capacitor/browser`；
   - 将 `capacitor.config.ts` 的 `webDir` 指向 `../web/dist`（使用 `VITE_BASE=./ pnpm --filter @farewatch/web build` 构建）；
   - 在 `apps/web/src/platform/bridge.ts` 增加 Capacitor 适配器分支（将 Token 存至 `@capacitor/preferences`、外链调用 `@capacitor/browser`）；
   - 执行 `npx cap sync` 即可在 Android Studio / Xcode 生成安装包。
