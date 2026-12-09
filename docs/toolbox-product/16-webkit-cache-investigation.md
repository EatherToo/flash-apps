# 16 · WebKit CacheStorage 隔离复现

## 环境与复现边界

2026-12-09，macOS 14.5 / arm64，Playwright 1.61.1。该 OS 的引擎安装路径为 `webkit_mac14_arm64_special-2251`，属于冻结构建；`browser.version()`/User-Agent 报告 26.5，仅作为驱动报告值记录，不据此声明验证了当前正式 Safari。

复现脚本为 `scripts/cache-storage-probe.mjs`。它直接使用 Playwright 启动单个浏览器实例，创建全新临时/磁盘配置和本机 HTTP 服务，不使用产品页面、项目 fixture、Dexie、Workbox、构建器或 CSP。服务端响应、资源内容、Cache-Control 和调用步骤对两个引擎一致。所有页面均报告 secure context。

每项操作包括：

1. 文档中 `cache.put` 内存 Response、`cache.put` 网络 Response、`cache.add`，随即重新打开 cache 并 `keys`/`match` 读回。
2. 同一页面刷新后读回刚写入的内存 Response。
3. 独立最小 Service Worker 缓存两个资源，通过 MessageChannel 报告 worker 内的条目和响应内容。
4. 禁用网络，导航已缓存的页面，同时记录实际服务器请求增量。

脚本中的原生 Service Worker 仅用于隔离诊断，不是产品缓存框架。产品仍由 Workbox 管理安装、激活和版本清理。

## 实际结果

| 引擎/模式 | 域名 | 文档立即读回 | 刷新后 | Worker 缓存 | 断网导航 |
| --- | --- | --- | --- | --- | --- |
| Chrome 158 临时 | 127.0.0.1 / localhost | 3 条，内容正确 | 内容正确 | 2 条，内容正确 | HTTP 200，`NATIVE_OFFLINE_OK` |
| Chrome 158 磁盘配置 | 127.0.0.1 / localhost | 3 条，内容正确 | 内容正确 | 2 条，内容正确 | HTTP 200，`NATIVE_OFFLINE_OK` |
| 冻结 WebKit 临时 | 127.0.0.1 / localhost | 3 条，内容正确 | 未命中 | 初次 2 条，内容正确 | internal error |
| 冻结 WebKit 磁盘配置 | 127.0.0.1 / localhost | 0 条，三种内容均未命中 | 未命中 | 0 条，未命中 | internal error |
| 冻结 WebKit 磁盘配置、有界面 | 127.0.0.1 | 0 条，三种内容均未命中 | 未命中 | 0 条，未命中 | internal error |

```text
node scripts/cache-storage-probe.mjs
{"cases":8,"failed":4,"platform":"darwin","architecture":"arm64","headless":true}

node scripts/cache-storage-probe.mjs --engine=webkit --mode=persistent --hostname=127.0.0.1 --headed
{"cases":1,"failed":1,"platform":"darwin","architecture":"arm64","headless":false}
```

这里的失败是按“写入后应可立即读回、刷新可恢复、原生 worker 可离线导航”要求真实计算的非零退出状态。所有断网导航的服务器请求增量均为 0。临时配置的初次内存命中并不代表可跨导航离线。

结论限定为：当前冻结 WebKit / macOS / Playwright 组合可在产品外复现 CacheStorage 异常，且异常不是仅由 headless、域名、产品 fixture 或 Workbox 引入。该原生异常足以解释产品中条目为空的现象；还不能分辨新 WebKit、正式 Safari 或新系统是否存在同一问题，需支持的更新测试主机对照。

## 已修复的产品问题

另有独立生产浏览器断言复现了产品误报：原生 cache 读回失败时，页面仍显示“平台壳已缓存”。原实现仅依据插件的安装成功回调设置就绪。

现改为：插件仍负责缓存生命周期，产品只读回当前壳所需 HTML、脚本和样式，要求成功响应与非空、可读取的响应体。缓存缺失、部分缺失、空响应、错误响应和读取异常均不算就绪，显示“离线缓存未就绪”。控制器及网络状态变化时重新检查，较早的异步结果不能覆盖较新的检查。

3 项核心 TDD 测试先因模块缺失失败，再验证上述边界；WebKit 的误报浏览器断言先因错误的“已缓存”文案失败，修复后通过。最终回归显式清理该测试配置的公开壳缓存来模拟回收，使这个负向要求在缓存正常的新引擎上仍有意义；原生 CacheStorage 异常由前述不清缓存的独立脚本复现。Chrome 原有专项保留并加强了真正可读时的就绪断言。

此修复保证当前状态提示真实，不声称修复了底层 CacheStorage。平台/运行域的原有离线成功要求仍保留失败断言，不绕过隔离或替换 Workbox 缓存后端。当前壳读回也不等于浏览器永不回收缓存，或所有独立应用都可离线。

## 复查命令

```sh
pnpm probe:cache-storage
pnpm probe:cache-storage --engine=chromium
pnpm probe:cache-storage --engine=webkit --mode=persistent --hostname=localhost
pnpm --filter @flash/toolbox test:webkit:offline
```

重现问题不需要模型凭据或付费请求。脚本只监听 loopback，结束时关闭浏览器并删除自己新建的配置目录。剩余最新 Safari、实机及低内存验收按 [15](15-acceptance-matrix.md) 继续保留。

## 第二环境对照

本机最初只有 Docker CLI、守护进程未运行；发现预装 Docker Desktop 后有界启动成功（29.5.3 / aarch64）。已开始用官方 `mcr.microsoft.com/playwright:v1.61.1-noble` 的 Linux/arm64 环境运行同一脚本，保持相同驱动版本以减少变量，只读挂载复现脚本，不挂载仓库、Docker socket、凭据或产品数据。

容器限制为 2 CPU、2GiB 内存和 256MiB shared memory，结束自动删除；这些限制只是测试资源边界，不是低内存实机证据。

对照已完成，镜像 digest 为 `sha256:5b8f294aff9041b7191c34a4bab3ac270157a28774d4b0660e9743297b697e48`，驱动 1.61.1、引擎报告 26.5：

```text
{"cases":4,"failed":4,"platform":"linux","architecture":"arm64","headless":true}
```

两个域名下，临时配置均能初次写入/读回 3 条文档缓存与 2 条 worker 缓存，但刷新后未命中，断网导航失败；持久配置均立即读回空条目与 null 内容，worker 缓存也为空，断网导航失败。所有断网导航的服务器请求增量为 0，脚本真实返回退出码 1。

因此不能再把该现象限定为 macOS 冻结构建专属：同一 Playwright 驱动版本下，macOS 与官方 Linux/arm64 镜像都能复现。此结果仍不足以区分驱动/WebKit 的共同限制与测试条件，也不代表正式 Safari 实机失败；后续应在不同受支持驱动版本或实际浏览器环境做独立对照。原产品离线成功断言仍保留失败，未据该结果放宽 sandbox、替换缓存后端或声称全部完成。
