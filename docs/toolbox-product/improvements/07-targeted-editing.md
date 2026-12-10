# 07 · 截图标注与预览位置选取

状态：A/B 已实现；交付范围与验证见 [实施记录](IMPLEMENTATION.md)。优先级 P2。共同约束见 [索引](README.md)。

## 目标与现有限制

用户希望点击预览区域后说“把这里改成下拉选择”。AppFrame 在独立 origin 的 opaque sandbox 执行，宿主不能读 DOM 或直接截取 iframe 内容。设计基线的运行协议为 1；当前已整体替换为协议 2，提供预览专属的受限协作选取消息，没有保留旧协议解析。截图标注只使用用户上传/粘贴的图片，不请求录屏权限。

分两阶段交付：A 使用用户提供的截图标注，B 运行壳协作选取。A 完成即可独立使用；B 不通过测试不能放宽 origin、CSP 或 sandbox。

## A：截图标注

附件预览增加“标注”。在本地 canvas 中绘制矩形、编号和简短说明，支持撤销笔画；复用现有图片读取、pica 缩放和附件持久化。导出标注图为发送图，原始截图仍按现有 originalBlobId 保留。

截图来源首期为上传/粘贴。可选浏览器屏幕捕获必须由用户手势发起并明确授权，捕获后立即停止 tracks；不承诺所有浏览器支持，不静默录屏。跨域 iframe 的 DOM 转图片库不能作为可靠截图方案。

用户看到实际发送的标注图和说明；只有明确发送后交给支持图片的所选模型。不支持图片时保留草稿并提示切换，不能自动上传或偷偷换模型。

## B：运行壳协作选取

可信 runtime bootstrap 安装编辑辅助监听，在宿主开启模式后高亮 hover 节点、点击选取、Escape 取消。阻止选取点击触发应用动作；事件隔离不能保证恶意应用配合，失败时降级截图。

拟议宿主到壳控制消息 `editor.select.start/stop`，壳到宿主响应 `editor.selection`。只在 preview 实例启用；published/historical 不安装可用编辑入口。消息与现有 capability 请求分开建 schema，不能让生成应用通过 appData 方法获得编辑控制权。

应审核当前握手与 MessageChannel 实现后定义新统一协议：消息验证端口绑定、instanceId、请求 nonce、长度与速率；过期实例响应丢弃。运行协议直接升级为目标版本，两端和编译产物契约同步替换，不保留 v1 消息解析或旧壳适配。版本不一致时阻止挂载并要求使用匹配构建，不能尝试旧协议。截图标注是独立输入功能，不作为旧协议适配通道。

## 选择上下文

拟议 `SelectionContext`：

```ts
type SelectionContext = {
  artifactId: string;
  sourceHash: string;
  viewport: { width: number; height: number };
  target: { tag: string; role?: string; label?: string };
  bounds: { x: number; y: number; width: number; height: number };
  pathHint?: string;
};
```

上下文是辅助线索，不是可信 DOM 事实或源码位置。label/pathHint 有界并脱敏；不读取密码、输入值、隐藏节点、整页 HTML、应用数据或任意属性。禁止直接用模型返回的 selector 操作 DOM。

若要把节点映射回源文件，需可信编译期生成映射并核验 sourceHash；首期没有此映射，只提交可读目标线索，不能声称精确文件行定位。布局变化或新产物生成后原选取标记过期。

## 层次与持久化

Contracts 放选择 DTO/控制消息 schema；Core runtime 负责受限通道与实例生命周期；apps/runtime bootstrap 负责选取层；UI editor 负责工具栏、标记审阅和 Composer。

A 的标注图通过已有附件根引用，不另开图片数据库。B 的选择信息先以明确文本加入 InputDraft，避免任意结构悄悄进入 Worker；以后新增结构化字段再同步 inputs、Worker 校验、归档和预算。

依赖库优先复用现有 canvas 能力或维护成熟的标注组件，评估触控、许可证与打包体积后固定版本；不引入 DOM 克隆/沙箱穿透框架。

## 实施与验收

1. A 先实现标注、撤销、导出和原图关联；断言发送图 Hash/大小及刷新恢复正确。
2. 用隔离 PoC 验证 B 的事件拦截和受限通道，完成威胁边界评审后接产品。
3. 测试错误 nonce、过期实例、畸形超长消息、伪造 selection 和退出模式清理。
4. 浏览器验收选取不触发按钮、滚动/响应式定位准确、Escape 返回焦点、新产物使选择过期。
5. 验证图片模型限制、无自动发送、无 DOM/数据泄漏；沙箱/CSP 原断言保持。
6. 跑 runtime、输入、备份、离线、协议版本拒绝验收及两端构建。触控标注需真实移动设备补验，不能用视口测试代替。

主要风险为截图能力差异与恶意 DOM 事件干扰。任一不可用时保留上传截图标注，禁止将宿主与运行壳改为同源解决。
