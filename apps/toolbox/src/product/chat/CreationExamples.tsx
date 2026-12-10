import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import type { AssistantRuntime } from "@assistant-ui/react";
const examples = [
  { title: "整理 CSV", prompt: "做一个本地 CSV 整理工具：我选择文件后，预览表格，自行选择空值和重复行的处理规则，显示处理前后数量，最后由我点击导出结果。适合整理日常表格。" },
  { title: "记录开销", prompt: "做一个个人开销记录工具：输入日期、金额、分类和备注，可以添加、编辑和删除记录，按月份查看总额和分类统计。数据保存在本机，适合每天记账。" },
  { title: "习惯打卡", prompt: "做一个习惯打卡工具：添加我想坚持的习惯，按日期打卡或取消，显示本周进度和连续天数。数据保存在本机，适合每天使用。" },
];
export function CreationExamples({ runtime, disabled, onFocus }: { runtime: AssistantRuntime; disabled: boolean; onFocus(): void }) {
  const [pending, setPending] = useState<string | null>(null);
  const fill = (prompt: string, append: boolean) => {
    const composer = runtime.thread.composer;
    composer.setText(append ? `${composer.getState().text}\n\n${prompt}` : prompt);
    setPending(null);
    requestAnimationFrame(onFocus);
  };
  return <>
    <div className="creation-examples" aria-label="需求示例"><small>示例需求，点击后可修改</small>
      {examples.map((item) => <button type="button" className="button secondary small" key={item.title} disabled={disabled} onClick={() => {
        if (runtime.thread.composer.getState().text.trim()) setPending(item.prompt);
        else fill(item.prompt, false);
      }}>{item.title}</button>)}
    </div>
    <Dialog.Root open={pending !== null} onOpenChange={(open) => !open && setPending(null)}><Dialog.Portal>
      <Dialog.Overlay className="dialog-overlay" /><Dialog.Content className="restore-dialog" onCloseAutoFocus={(event) => { event.preventDefault(); onFocus(); }}>
        <Dialog.Title>如何填入示例？</Dialog.Title><Dialog.Description>已有文字和附件会保留，只有选择替换时才替换文字。</Dialog.Description>
        <div><Dialog.Close className="button secondary">取消</Dialog.Close>
          <button className="button secondary" onClick={() => fill(pending!, true)}>追加示例</button>
          <button className="button primary" onClick={() => fill(pending!, false)}>替换文字</button></div>
      </Dialog.Content>
    </Dialog.Portal></Dialog.Root>
  </>;
}
