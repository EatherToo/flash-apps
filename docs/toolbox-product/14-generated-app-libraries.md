# 14 · 生成应用的开源库复用

## 1. 平台用库，生成应用也不重复实现基础算法

“应用层优先开源”同时落实到生成产物。Agent 不应从零写 CSV parser、二维码编码、货币十进制计算或图表引擎。

这不等于开放任意 npm/CDN。新增一份**构建时固定的审核库目录**：生成代码通过明确 alias 导入，Artifact Worker 从本机目录解析并打包；不运行 npm、不请求模型指定的远程 URL。

它是内部生成能力，不新增模板市场、依赖管理页或“安装库”入口。

## 2. 库目录及交付顺序

| 需求 | 候选库 | 本次查询版本/许可证 | 进入方式 |
| --- | --- | --- | --- |
| CSV 导入/导出 | `papaparse` | 5.7.1 / MIT | 首批真实场景启用 |
| 二维码编码 | `qrcode` | 1.5.4 / MIT | 对应应用验收时启用 |
| 金额与精确小数 | `decimal.js` | 10.6.0 / MIT | 出现精确金额需求时启用 |
| 日期处理 | `date-fns` | 4.4.0 / MIT | 按实际使用函数加入构建目录 |
| 可视化 | `chart.js` | 4.6.3 / MIT | 需要真实图表时按注册模块加入 |

这是候选/启用顺序，不表示查询了 npm 元数据就已经审核代码。每个条目需通过浏览器打包、输入边界、依赖与许可证检查。较少发布不自动否定成熟库，版本新也不自动等于安全。

JSON 格式化首先复用原生 `JSON.parse/stringify`；普通 ID 用 `crypto.randomUUID`；小型样式用 CSS。已有可靠平台能力时不为了凑库增加依赖。

## 3. 产品维护的目录契约

```ts
interface ApprovedLibrary {
  alias: string;              // 例如 @flash/lib/csv
  packageName: string;        // papaparse
  version: string;            // 审核通过后锁定的具体版本
  artifactHash: string;       // 固定库资源清单的 hash
  apiDocumentId: string;      // 发给 Agent 的短 API 文档
  entryPath: string;          // 审核目录内的浏览器 ESM 入口
  resourceRefs: string[];     // 全部传递运行资源，含必要 worker
  licenseIds: string[];
  noticeBlobIds: string[];
  policyVersion: number;
}
```

alias 只是固定解析名，不自造一套镜像算法 API。能直接 re-export 上游浏览器 API 就不包无意义的类；只有能力绑定、文件句柄或统一错误需要适配时才写窄 facade。

原生依赖、未审核的可选依赖和动态远程加载全部排除。库如确实需要 Worker，只允许固定资源与受控计算入口，不照搬默认 CDN/远程 worker 配置。

## 4. 预打包与生成产物

流程：

1. 产品构建时用 native esbuild 把审核通过库准备为浏览器 ESM 资源包，解析所有允许的传递依赖。
2. 库包按内容 hash 静态发布并在使用前准备到本地；携带 LICENSE/NOTICE 和 API 文档。
3. Artifact Worker 的 VFS resolver 只接受项目相对路径、固定 runtime SDK alias、已启用目录 alias。
4. 生成应用 import 固定 alias；本次构建解析出实际版本与 hash，写入 Artifact 的 dependency lock。
5. 产物包含实际使用的库代码与资源，运行不依赖 npm、在线 CDN 或可变 “latest”。
6. 库字节、资源数和许可证都计入 Artifact 预算。升级目录不改变已经发布的历史产物。

```js
// 仅为生成代码的导入示例；实际导出以目录里的 API 文档为准。
import Papa from '@flash/lib/csv';
import { flash } from '@flash/runtime';
```

“首版不支持任意 npm 安装”保留；先前“所有非项目 import 一律拒绝”修正为“项目内文件与审核目录 alias 可用”。不能通过 `external` 跳过缺失依赖，或在运行时 fetch 未审核包。

## 5. Agent 如何选择库

- Session 初始上下文只提供已启用库的用途、alias、固定版本和 API 摘要。
- 文档过大时用一个只读 `read_app_library` 产品工具渐进读取；它只按已知 ID 返回本地文档，不联网、不执行代码。
- 系统规则明确：“可用库覆盖的功能优先使用，不自行实现解析器/编码器；遇到目录不支持的能力先说明限制或选择简化实现。”
- Agent 可以写组合与业务逻辑，但不能修改库源码、版本锁或新增目录条目。
- 没有合适库时，只有小而确定的业务计算才直接生成；复杂通用能力留待产品接入成熟库，不通过生成大量替代实现强行满足。

## 6. 库不绕过能力代理

- CSV 仅解析用户选中的本地内容；不启用库的 URL download 模式。
- 账本通过 AppData API 保存，不能因为某库支持 IndexedDB 就让它直连平台数据库。
- 文件导出通过 `files.createOutput/download`，不照搬库示例中的任意自动下载。
- 图表不额外取得远程字体、图片、地图库或插件。
- 图片相关库不直接将原图上传第三方服务。
- 审核库依然在生成应用的隔离环境运行，不因“来自开源项目”而进入平台特权线程。

CSV 导出还需产品规则处理公式注入风险；复用 PapaParse 的相应选项时应验证真实 Excel/表格软件行为，不把“正确编码 CSV”当成“所有接收端都安全”。

## 7. 验收与扩展

每个启用条目需有：

- 无网络环境下的浏览器打包与运行测试。
- 依赖锁和产物 hash，可追踪来源与上游版本。
- 功能样例与输入边界样例，如引号/换行 CSV、Unicode 二维码、十进制金额。
- 无未预期网络请求、无 Node builtin 泄漏、Worker/CSP 兼容。
- 第三方许可声明进入产物和导出包。

实施不一次审所有候选库：先以 CSV 打通“目录 → Agent → 本地打包 → 隔离运行 → 发布 → 导出恢复”，再按真实应用扩展。

来源：[PapaParse](https://github.com/mholt/PapaParse)、[node-qrcode](https://github.com/soldair/node-qrcode)、[decimal.js](https://github.com/MikeMcl/decimal.js)、[date-fns](https://github.com/date-fns/date-fns)、[Chart.js](https://github.com/chartjs/Chart.js)。版本及许可证取自本次 npm metadata 查询，不代表所有候选已完成入库审核。
