# 10 · 应用数据、文件与权限代理

## 1. 数据范围

生成应用保存的账本、任务、配色等属于 AppData，不属于工作区源文件。通过平台代理访问，不能直接拿平台 IndexedDB handle。

AppData 持久层直接复用产品 Dexie 表/事务；协议 JSON 部分复用产品 Zod Schema，二进制用浏览器 structured clone/Transferable 与 Streams。不写自定义 JSON 序列化器、数据库内核或跨 origin 通用 RPC 框架。权限绑定、revision 和幂等收据是这里保留的业务逻辑。

命名空间由宿主绑定：

```text
published:<projectId>:schema:<n>       当前发布应用数据
preview:<projectId>:<draftEpoch>      草稿体验数据
historical:<projectId>:<releaseId>    历史发布预览数据
```

正常兼容发布继续使用同一 published 数据空间，不能每次发布创建空白数据库。预览默认空白/样例；允许用户明确复制当前应用数据作为预览快照时提示这会复制敏感数据，并且不自动送给模型。

## 2. 生成应用可调用的窄接口

```ts
interface FlashAppAPI {
  data: {
    get(key: string): Promise<{ value: unknown; revision: number } | null>;
    set(input: {
      key: string;
      value: unknown;
      expectedRevision: number | null;
      operationId: string;
    }): Promise<{ revision: number }>;
    remove(input: {
      key: string; expectedRevision: number; operationId: string;
    }): Promise<void>;
    list(input: { prefix?: string; cursor?: string; limit: number }):
      Promise<{ items: unknown[]; cursor?: string }>;
  };
  files: {
    pick(options: { accept: string[]; multiple: boolean }):
      Promise<Array<{ handle: string; name: string; size: number; mime: string }>>;
    read(handle: string): Promise<ArrayBuffer>;
    createOutput(input: {
      suggestedName: string; mime: string; bytes: ArrayBuffer;
    }): Promise<{ handle: string }>;
    download(input: { handle: string; suggestedName: string }): Promise<void>;
  };
  compute: {
    run(input: {
      entry: string; args: unknown; operationId: string;
    }): Promise<{ value: unknown; outputHandles: string[] }>;
  };
}
```

这是拟新增 `app-runtime-sdk` 契约。实际实现还需 JSON Schema、传输分块与字节限制；不直接把 unknown 当可信数据写进页面。

接口不接受 projectId、origin、任意路径或任意 URL。单实例获得的数据范围由 MessagePort binding 决定。

## 3. 写入与并发

- AppData 记录带 revision，写操作使用 expectedRevision CAS；同 key 冲突返回 `DATA_CONFLICT`。
- operationId 唯一绑定实例、数据命名空间和操作指纹；重复请求返回原收据。
- 同一应用在两个独立标签页编辑数据时不能“最后写入静默覆盖”。生成应用模板提供冲突提示和重新读取方法。
- 多 key 原子操作如确有需要，新增有上限的 `data.batch`，不能在前端循环 set 后声称已事务化。
- 不同项目即使传相同 key 也无法访问同一数据；预览与发布之间同理。
- 每应用初始预算 50MiB，单 JSON 记录 256KiB；同时受浏览器总配额限制。大二进制单独 Blob 存储，不把 ArrayBuffer 转 JSON 数组。

## 4. 数据 Schema 演进

首版不执行模型生成的任意生产数据迁移脚本：

- 允许向后兼容的字段新增、可选字段和默认值读取。
- 删除/改含义/改存储结构需要显式 Schema 变化，发布检查阻断，保留当前已发布应用。
- Agent 应优先生成兼容读取方式，不能为了新代码能跑而清空用户数据。
- 跨 schemaVersion 发布暂不支持“一键继续”，需要单独设计快照、迁移预检、回滚和旧标签页只读策略。
- 历史版本进入独立数据空间，不拿新数据格式强行运行旧代码。

若后续开放迁移：在新命名空间复制、受控迁移、验证后原子切换代码与数据指针；发布与数据切换必须成为同一产品事务，不采用先切代码再迁数据。

## 5. 文件输入

iframe 的请求无法凭空获得可信浏览器用户手势。`files.pick` 向平台请求后，由宿主层出现明确“选择文件”操作，用户实际点击平台控件才打开系统选择器。

- 只获得用户选中的文件句柄，句柄为不透明随机 ID，绑定当前实例。
- 默认不长期保留完整文件。需要保存文件内容到 AppData 时使用单独明确操作。
- 文件名是显示内容，不能用它拼系统路径或 HTML。
- 指定 MIME/扩展名仅作 UI 提示，读取后还需长度和格式校验。
- 批量大文件处理采用分块和进度，避免将全部内容经 JSON RPC 复制多遍。
- 文件输入给应用不等于允许把文件内容发给 Agent；向模型发送需要用户在聊天中明确附加。

## 6. 下载和计算

应用通过 `files.createOutput` 把输出交给平台，返回同实例内有期限的句柄；`files.download` 让宿主显示可点击下载入口。文件名去除路径字符，限制数量和总字节，不开放 iframe 任意自动下载。

读文件、输出和计算传输使用专门的二进制协议分块/Transferable，不能套用仅接受 JSON 的 SDK Worker RPC。单次输出初始上限 20MiB，每实例临时输出合计 50MiB，超限拒绝；大于消息预算时分块并验证总长度。

CPU 密集处理可调用平台创建的独立计算 Worker。`compute.run.entry` 只指向当前已验证 Artifact 中的计算模块，不接受任意 URL 或一段临时代码。参数只允许有界结构化数据及本实例文件引用，约束输入/输出大小、运行时间、日志和并发。

计算模块优先复用审核库：例如 PapaParse 处理 CSV、decimal.js 处理精确金额、qrcode 生成二维码。算法库运行在应用/隔离计算环境内，不能借由库的插件、URL 读取或自己的存储绕过上面的能力代理。

停止计算通过 terminate，仍需清理临时文件与 Object URL。终止不撤销已经完成的数据写入，能力收据决定实际结果。

## 7. 能力授权

| 能力 | 首版规则 |
| --- | --- |
| 读取当前应用数据 | Manifest 声明 + 宿主范围绑定 |
| 写入当前应用数据 | Manifest 声明 + CAS/幂等/配额 |
| 文件选择 | 每次真实用户交互，绑定选择结果 |
| 下载文件 | 用户确认下载入口 |
| 计算 Worker | Artifact 代码 + 有界执行 |
| 任意联网/摄像头/剪贴板读取/跨应用数据 | 首版不提供 |

编辑页粘贴图片用用户 paste 事件，不代表生成应用也获得剪贴板权限。

拒绝时返回结构化 `CAPABILITY_DENIED`，生成应用应有可理解提示。能力新增在发布确认中列出，不能因为原型曾显示“完全访问”就默认全部授权。

## 8. 验收

跨项目读写被拒绝；两个标签页 CAS 冲突可恢复；重复写不执行两次；预览不改真实账本；停止计算释放资源；文件读请求无法越过句柄；没有可信点击不会直接弹系统文件框；下载洪泛被限制；不兼容 Schema 发布失败。
