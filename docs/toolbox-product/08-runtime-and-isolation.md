# 08 · 独立应用运行器与隔离

## 1. 运行器边界

生成代码永远不作为 React 组件加载到平台主线程。不使用 `dangerouslySetInnerHTML` 加载完整应用，不在带凭据的 Agent Worker 中 eval。

独立使用页与草稿预览共用运行器：

```ts
interface RuntimeController {
  mount(spec: {
    artifactId: string;
    projectId: string;
    releaseId?: string;
    mode: 'preview' | 'published' | 'historical';
    dataNamespace: string;
  }): Promise<{ instanceId: string }>;
  subscribe(listener: (event: RuntimeEvent) => void): () => void;
  reload(): Promise<void>;
  dispose(): Promise<void>;
}
```

这些是产品新接口。SDK `createSandboxRuntime` 目前服务于 standalone JS/Skill 脚本执行，不是 HTML 渲染器，其 `unsafe-eval` 实现不直接复制到新应用运行壳。

这一层保留薄的产品 bootstrap/能力代理，因为没有通用库能替本产品决定权限、数据空间和发布身份。解析和打包复用 parse5/css-tree/esbuild；不自研浏览器 parser 或 JS 解释器。新受信计算/打包 Worker 可用 Comlink，但不向生成应用暴露一个 Comlink 远程 Repository 对象。

## 2. Manifest

```ts
interface AppManifest {
  formatVersion: 1;
  name: string;
  description: string;
  entry: 'index.html';
  script: 'main.js';
  stylesheet: 'style.css';
  runtimeProtocolVersion: 1;
  capabilities: Array<
    'appData.read' | 'appData.write' |
    'files.pick' | 'files.download' | 'compute.run'
  >;
  dataSchemaVersion: number;
}
```

能力名称和文件路径使用 Schema 固定约束，不能传一个任意字符串扩展权限。运行 Artifact 固定了 Manifest，不因后来修改草稿获得新能力。

## 3. iframe 与 CSP

运行壳位于独立 origin，建议不同站点；不设置认证 Cookie，不提供平台 API。

首版 iframe 使用 `sandbox="allow-scripts allow-forms"`，不启用 `allow-same-origin`、top-navigation、popups 或 downloads。`allow-forms` 仅让页面内表单的 submit 事件可触发（应用常用 `<form>` 处理回车提交），实际提交仍被 CSP `form-action 'none'` 阻止；文件下载通过平台代理完成。

运行域由响应头设置基础 CSP；受信 bootstrap 先握手，再把已验证资源载入当前隔离文档。静态部署使用构建时确定的 bootstrap 脚本 hash，不依赖服务端按请求生成 nonce。策略需覆盖所有资源类型，起点如下：

```text
default-src 'none';
script-src 'sha256-<trusted-bootstrap-hash>' blob:;
style-src 'unsafe-inline';
img-src blob: data:;
font-src blob:;
worker-src blob:;
connect-src 'none';
frame-src 'none';
object-src 'none';
base-uri 'none';
form-action 'none';
```

部署实现需验证 opaque origin、Blob 与 Worker 在目标浏览器的实际行为；上述是策略设计，不是一段未经验证即可上线的 CSP。

- bootstrap hash 随受信运行壳构建产生，只允许固定引导脚本；握手用另一个每实例随机 nonce，与 CSP hash 不混用。部署不能把占位 hash 原样上线。
- Worker 打包产物为不含远程依赖的 Blob；不需要 `unsafe-eval`。
- 模板中移除/拒绝事件属性和脚本只是输入约束，**隔离真正依赖 sandbox、origin 和能力代理**。
- 运行壳接收到的 bundle 是不可信内容，不能先在运行壳特权上下文执行，再声称被 iframe 隔离。

## 4. 初始化和消息协议

宿主创建 iframe、随机 nonce、instanceId 和 MessageChannel。初始化时检查 iframe WindowProxy 身份，把专用 port 转交给受信 bootstrap；后续 RPC 只用该 port。

opaque iframe 的 `event.origin` 可能是 `"null"`，不能仅凭 origin 或消息里的 projectId 认证。可以在初始化使用必须的 `targetOrigin: '*'`，但不能因此放弃 `event.source === iframe.contentWindow` 与 nonce/port 绑定。bootstrap 在加载生成代码前完成握手并关闭全局初始化监听。

```ts
type RuntimeRequest = {
  protocol: 1;
  instanceId: string;
  requestId: string;
  capability: string;
  payload: unknown;
};
type RuntimeReply = {
  protocol: 1;
  requestId: string;
  ok: boolean;
  value?: unknown;
  error?: { code: string; message: string; retryable: boolean };
};
```

宿主通过已保存的 port binding 得到 projectId/releaseId/dataNamespace，不采信请求中自称的项目或权限。每条请求做 Schema、大小、速率、并发和实例生命周期校验。

实例销毁后关闭 port，撤销能力、Blob URL 和待处理请求，迟到回复作废。实例 generation 防止旧消息写入新实例。

## 5. 资源装载

受信 bootstrap 接收固定 Artifact 的资源表，核验 hash，将允许的资源转换为文档内 Blob URL：

1. 模板和样式先用已验证的 parse5/css-tree 处理管线重写资源引用；尽量在 Artifact 准备阶段完成，bootstrap 仅按固定资源表装载，不再做字符串正则模块解析。
2. 打包脚本通过 Blob 执行，使用窄 `flash` runtime bridge。
3. CSP 不开放远程图片、脚本和字体。
4. 虚拟路径、 MIME、字节数及压缩膨胀预算在 Artifact 准备和运行加载时都检查。

相对路径不能依赖平台 origin 的 URL。运行器不得让 `fetch('/api')` 自动获得平台接口，也不能因为方便而启用 `allow-same-origin`。

## 6. 错误与超时

- 收集 `error`、`unhandledrejection`、启动超时与有限 console 输出；只展示有限字符串，不反序列化任意页面对象。
- 日志每实例初始上限 500 条、256KiB；超限合并并标记截断。
- CPU 密集任务放隔离计算 Worker，可按 10 秒默认时间预算 terminate；用户可停止。
- HTML 应用没有通用“30 秒结束”概念；持续运行时采用心跳与无响应检测。
- **iframe 不提供严格 CPU/内存配额。** 恶意同步死循环可能影响页面/renderer；移除 iframe 的 watchdog 不保证在所有浏览器都能抢占。首版不宣称可安全执行所有不受信代码。
- 异常退出仅结束实例，不撤销已提交 AppData 操作；重新加载按幂等收据恢复。

## 7. 网络限制的真实保证

`connect-src 'none'` 能限制 fetch/WebSocket 等，不是所有浏览器通信渠道的完整封锁。例如不可信文档自导航到外部 URL 的处理，不能依靠一个普遍受支持的 CSP `navigate-to` 指令保证阻断。

因此首版保证：

- 生成应用得不到平台凭据、其他项目数据、任意主机文件或自由网络代理。
- 用户显式选择交给某应用的数据，仍可能被该应用代码读取；不承诺“数据绝不可能出网”的绝对保证。
- 默认不开放网络能力；未通过运行安全验证的产物不能发布。
- 如果产品定位要求“任意代码严格无网络且可强制资源配额”，浏览器 iframe 方案不足，必须改用受控解释器或隔离服务端执行，本方案不冒充已经解决。

首版面向用户自建个人小应用，不建设第三方公开应用市场。第三方包导入先审查 Manifest/格式并标记不受信，不自动运行。

## 8. 验收

真实浏览器测试：跨域 iframe 读平台 DOM/IDB 失败；伪造项目 ID、旧 port、重复请求和超量消息被拒绝；远程脚本/图片/fetch 被 CSP 限制；无 allow-same-origin；发布页无 Key；本地模块与 Blob Worker 能运行；异常、停止与销毁能清理。

测试报告必须记录无法保证的自导航和 renderer 资源限制，不能把若干阻断样例写成“安全沙箱已完全验证”。
