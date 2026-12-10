# 08 · 创建应用副本

状态：已实现；交付范围与验证见 [实施记录](IMPLEMENTATION.md)。优先级 P1。共同约束见 [索引](README.md)。

## 现状与用户流程

实施前需要导出应用包再导入为新草稿。当前菜单已提供“创建副本”，确认名称与固定内容来源后，在同一事务创建独立草稿并进入编辑。

来源明确为“当前发布”或“当前草稿”。有发布时默认当前发布；只有草稿时默认草稿。正在生成的草稿不可作为复制来源，避免复制中间状态；仍可复制不可变当前发布。

默认不复制使用数据、对话、凭据、待发输入、编辑租约、历史发布和运行记录。新项目未发布，不自动调用模型。首期不增加“连数据一起复制”开关，避免与 09 的测试副本概念混淆。

## 读取与事务

Core `projects/duplicate-project.ts` 拟议：

```ts
type DuplicateProjectCommand = {
  operationId: string;
  sourceProjectId: string;
  source:
    | { kind: "draft"; expectedRevision: string }
    | { kind: "release"; releaseId: string };
  name: string;
};
```

输入在 Contracts 以以上判别联合定义。读取来源快照和 Blob/依赖锁，验证路径、Hash、配额和源项目可见。发布来源使用 release.sourceCheckpointId 的源文件，而不是从编译后 HTML/JS 反向还原源码。

同一 Dexie 事务内再次校验来源、创建新的 project/draft/files、写操作收据。草稿来源核验 idle、revision 和无未结算写入；发布来源核验 release 归属和检查点完整。目标新 projectId/draftId/revision/contextEpoch 独立，nextReleaseNumber=1，无 currentReleaseId/sessionId。

源不需要被目标长期依赖：复制 draftFiles 指针共享不可变内容寻址 Blob，保留独立 dependencyLock；新 draftFiles 成为 GC 根。后续改副本采用现有 CAS，不影响来源。

## 幂等与持久化

新增项目级操作收据可用已有 settings 行 `project-copy:<operationId>`，记录请求 fingerprint 和 targetProjectId。重复点击/超时重试返回同一项目，参数不同同 ID 拒绝。收据和项目在同一事务可见。

收据仅保留目标身份，不长期根引用源项目；永久删除目标时清理收据。目标契约统一使用该收据格式；归档只导出明确允许的业务设置，过滤本地操作收据，不增加旧收据读取路径。

事务前生成的 ID 和 fingerprint 固定用于同一操作。配额不足或来源丢失时整体回滚，没有空壳项目；UI 保留名称和来源以便重试。

## 代码归属

复用 projects/snapshots、persistence/blob-store 的快照和不可变内容校验；不要经下载 ZIP 往返完成站内复制，也不把创建项目的依赖锁默认为空。

通过 Core 公共入口暴露用例；菜单/弹窗归 LibraryPage 相邻组件。只读 source 查询与目标写入都在 Core，不在 React 手拼表行。

## 实施与验收

1. TDD 覆盖草稿/发布来源、依赖锁、资源文件、同 ID 幂等、参数冲突、来源被删、运行中和配额失败。
2. 实施快照准备、事务复检和操作收据；接入 12 菜单。
3. 浏览器验收副本未发布、无模型请求、使用数据为空；修改和删除来源不破坏副本。
4. 验证副本首次发布为 V1，源码 Hash 与所选源一致；图片资源和审核库可运行。
5. 跑项目/GC 单元、产品复制、发布和备份回归；确认删除副本后无无主收据。

依赖 [12](12-card-action-menu.md) 的交互入口，可先直接从现有操作弹窗交付用例。风险主要是依赖锁漏拷贝、误复制执行身份和 GC 把共享 Blob 当独占删除。
