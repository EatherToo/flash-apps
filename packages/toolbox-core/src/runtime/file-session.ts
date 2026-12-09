/** Handles and user-approved file access are scoped to one runtime instance. */
import { z, invariant, LIMITS } from "@flash/toolbox-contracts";
const pickSchema = z.strictObject({
  accept: z
    .array(
      z
        .string()
        .max(100)
        .regex(/^(\.[a-zA-Z0-9]+|[\w.+-]+\/[\w.*+-]+)$/),
    )
    .max(20),
  multiple: z.boolean(),
});
const outputSchema = z.strictObject({
  suggestedName: z.string().min(1).max(200),
  mime: z
    .string()
    .max(100)
    .regex(/^[\w.+-]+\/[\w.+-]+$/),
  bytes: z.instanceof(ArrayBuffer),
});
const handleSchema = z.strictObject({ handle: z.string().uuid() });
const downloadSchema = z.strictObject({
  handle: z.string().uuid(),
  suggestedName: z.string().min(1).max(200),
});
export interface PickOptions {
  accept: string[];
  multiple: boolean;
}
export interface FileHost {
  pick(options: PickOptions, signal: AbortSignal): Promise<File[]>;
  download(blob: Blob, name: string, signal: AbortSignal): Promise<void>;
  maxTotalBytes?: number;
}
async function abortable<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () =>
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([promise, cancelled]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
function safeName(name: string) {
  return (
    name.replace(/[\\/\u0000-\u001f\u007f]/g, "_").slice(0, 200) || "output.bin"
  );
}
export class FileCapabilitySession {
  private files = new Map<
    string,
    { file: Blob; name: string; output: boolean }
  >();
  private controller = new AbortController();
  private picking = false;
  constructor(private host: FileHost) {}
  usage() {
    return {
      files: this.files.size,
      bytes: [...this.files.values()].reduce(
        (sum, row) => sum + row.file.size,
        0,
      ),
    };
  }
  private assert() {
    invariant(
      !this.controller.signal.aborted,
      "INSTANCE_CLOSED",
      "文件能力已随运行实例关闭。",
    );
  }
  async pick(raw: unknown, signal: AbortSignal) {
    this.assert();
    const parsed = pickSchema.safeParse(raw);
    invariant(parsed.success, "INVALID_PAYLOAD", "文件选择参数无效。");
    invariant(
      !this.picking,
      "FILE_PICK_BUSY",
      "已有文件选择请求，请先完成或取消。",
    );
    this.picking = true;
    const combined = AbortSignal.any([signal, this.controller.signal]);
    try {
      const selected = await abortable(
        this.host.pick(parsed.data, combined),
        combined,
      );
      this.assert();
      combined.throwIfAborted();
      invariant(
        parsed.data.multiple || selected.length <= 1,
        "FILE_LIMIT",
        "本次只允许选择一个文件。",
      );
      invariant(
        selected.length <= 20 &&
          selected.every((file) => file.size <= LIMITS.artifactBytes),
        "FILE_QUOTA",
        "最多选择 20 个文件，每个不超过 20MiB。",
      );
      invariant(
        this.usage().bytes +
          selected.reduce((sum, file) => sum + file.size, 0) <=
          (this.host.maxTotalBytes ?? 50 * 1024 * 1024),
        "FILE_QUOTA",
        "运行实例临时文件超过 50MiB。",
      );
      return selected.map((file) => {
        const handle = crypto.randomUUID();
        this.files.set(handle, { file, name: file.name, output: false });
        return { handle, name: file.name, size: file.size, mime: file.type };
      });
    } finally {
      this.picking = false;
    }
  }
  async read(handle: string) {
    this.assert();
    const row = this.files.get(handle);
    invariant(row, "FILE_HANDLE_INVALID", "文件句柄不存在或已失效。");
    return row.file.arrayBuffer();
  }
  async createOutput(raw: unknown) {
    this.assert();
    const parsed = outputSchema.safeParse(raw);
    invariant(parsed.success, "INVALID_PAYLOAD", "导出文件参数无效。");
    const input = parsed.data;
    invariant(
      input.bytes.byteLength <= LIMITS.artifactBytes &&
        this.usage().bytes + input.bytes.byteLength <=
          (this.host.maxTotalBytes ?? 50 * 1024 * 1024),
      "FILE_QUOTA",
      "导出文件超过运行实例预算。",
    );
    const handle = crypto.randomUUID();
    this.files.set(handle, {
      file: new Blob([input.bytes], { type: input.mime }),
      name: safeName(input.suggestedName),
      output: true,
    });
    return { handle };
  }
  async download(raw: unknown, signal: AbortSignal) {
    this.assert();
    const parsed = downloadSchema.safeParse(raw);
    invariant(parsed.success, "INVALID_PAYLOAD", "下载参数无效。");
    const row = this.files.get(parsed.data.handle);
    invariant(
      row?.output,
      "FILE_HANDLE_INVALID",
      "请先生成输出文件，不能直接下载输入句柄。",
    );
    const combined = AbortSignal.any([signal, this.controller.signal]);
    await abortable(
      this.host.download(
        row.file,
        safeName(parsed.data.suggestedName),
        combined,
      ),
      combined,
    );
  }
  async handlePick(method: string, payload: unknown, signal: AbortSignal) {
    if (method === "pick") return this.pick(payload, signal);
    const parsed = handleSchema.safeParse(payload);
    invariant(
      parsed.success && method === "read",
      "INVALID_PAYLOAD",
      "文件读取参数无效。",
    );
    return this.read(parsed.data.handle);
  }
  async handleDownload(method: string, payload: unknown, signal: AbortSignal) {
    if (method === "createOutput") return this.createOutput(payload);
    invariant(method === "download", "CAPABILITY_DENIED", "不支持此文件操作。");
    await this.download(payload, signal);
    return null;
  }
  dispose() {
    this.controller.abort(new DOMException("Runtime disposed", "AbortError"));
    this.files.clear();
  }
}
