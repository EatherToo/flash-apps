# 04 · 预览尺寸切换与展开预览

状态：已实现；交付范围与验证见 [实施记录](IMPLEMENTATION.md)。优先级 P1。共同约束见 [索引](README.md)。

## 现状与目标

editor/EditorPage 把 AppFrame 放在可伸缩预览 Panel；iframe 随容器布局，缺少独立目标宽度。新增尺寸工具栏，帮助用户检查生成应用的响应式布局，同时保持测试数据和运行实例连续。

## 用户交互

预设为“自适应”“手机 390”“平板 768”“桌面 1280”，单位 CSS px，属于初始产品值。选定预设后显示真实目标宽度；“展开预览”把聊天折叠并扩大预览区域，退出时恢复原聊天宽度/折叠状态。

预设宽于容器时显示横向滚动；首期不使用 CSS transform 缩小应用，不用 zoom 冒充改变 iframe 的 CSS viewport。手机页面默认自适应，预设菜单折叠为一个尺寸选择入口。

展开后不同时渲染第二个 AppFrame，避免两个运行实例同时操作测试数据。键盘 Escape 可退出展开；尺寸按钮可键盘选择、当前值同时用文本和状态表达。

## 模块与状态

新增 editor/PreviewToolbar.tsx 和 PreviewViewport.tsx，页面仅组合。布局样式归 product/styles/layout.css，功能样式以 preview 命名收敛，保持全局导入顺序。

偏好使用 infrastructure/preferences.ts 的校验读写：`{ version:1, mode:'auto'|'phone'|'tablet'|'desktop' }`。只保存模式；展开是临时状态，不写入项目、发布或应用数据。不新增数据库字段。

外层 viewport 设置 overflow:auto；内层 iframe 容器设置 width 为目标宽度，auto 时 width:100%。检查现有 .live-app-frame/.runtime-container 的 min-width、flex 和 height，避免被 Panel 的 shrink 规则压回可用宽度。

展开优先复用原 Panel 与挂载节点，借布局状态隐藏聊天和导航占位；不通过切换 React key 或移动 iframe DOM 导致重挂载。若浏览器移动节点会重新导航，保持节点原位，仅改变祖先布局。

## 生命周期与限制

切换尺寸只改变 CSS，不改变 artifact、namespace 或 reload。没有刷新应用，没有清空测试数据，也不产生 runtime loaded 的新检查记录。退出展开恢复用户此前布局，过程中用户重新调整宽度时以最新明确操作为准。

不能宣称这是 iPhone/Safari 实测；媒体查询只覆盖 viewport 条件，UA、DPR、触控、键盘和浏览器行为不随预设改变。界面提示可简写为“布局预览”，无需铺陈开发术语。

## 实施步骤

1. 检查 Panel 和 AppFrame 的现有尺寸规则，增加单一视口包装。
2. 增加预设、工具栏和偏好容错；存储不可用时正常使用内存默认值。
3. 实施展开/还原和焦点返回，确保 AppFrame 实例不变。
4. 在确定性应用内提供宽度/媒体查询标记，仅用于测试探针。

## 验收

- 390/768/1280 预设使 iframe 的 innerWidth 对应目标值；空间不足可滚动。
- 切换预设和展开前后 runtime instanceId、测试记录和应用当前输入保持。
- 展开再退出恢复此前 Panel 布局；聊天原本折叠时仍按原状态恢复。
- 窄屏、200% 浏览器缩放和键盘均可使用工具栏，控制区域不覆盖应用点击。
- 非法偏好值按无有效选择处理；发布运行视图不启用编辑器尺寸工具栏。

以产品浏览器测试验证行为与实例连续性，并运行两端类型/构建检查；纯布局不新增镜像单元测试。与 [13](13-mobile-editor-flow.md) 共用预览区，不用自动切换覆盖用户尺寸选择。
