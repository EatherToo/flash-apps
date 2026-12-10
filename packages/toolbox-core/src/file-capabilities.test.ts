import { describe, expect, it, vi } from "vitest";
import { FileCapabilitySession } from "./runtime/file-session";
describe("user-mediated file capabilities", () => {
  it("binds selected file handles to one instance and reads exact binary content", async () => {
    const picker = vi.fn(async () => [
      new File(["a,b\n1,2"], "data.csv", { type: "text/csv" }),
    ]);
    const files = new FileCapabilitySession({
      pick: picker,
      download: async () => {},
    });
    const selected = await files.pick(
      { accept: ["text/csv"], multiple: false },
      new AbortController().signal,
    );
    expect(picker).toHaveBeenCalledOnce();
    expect(
      new TextDecoder().decode(await files.read(selected[0]!.handle)),
    ).toBe("a,b\n1,2");
    const other = new FileCapabilitySession({
      pick: picker,
      download: async () => {},
    });
    await expect(other.read(selected[0]!.handle)).rejects.toMatchObject({
      code: "FILE_HANDLE_INVALID",
    });
  });
  it("prepares output without downloading until the host interaction is requested", async () => {
    const downloads: Array<{ name: string; blob: Blob }> = [];
    const files = new FileCapabilitySession({
      pick: async () => [],
      download: async (blob, name) => {
        downloads.push({ name, blob });
      },
    });
    const output = await files.createOutput({
      suggestedName: "../../result.txt",
      mime: "text/plain",
      bytes: new TextEncoder().encode("result").buffer,
    });
    expect(downloads).toHaveLength(0);
    await files.download(
      { handle: output.handle, suggestedName: "../../result.txt" },
      new AbortController().signal,
    );
    expect(downloads[0]!.name).not.toMatch(/[\\/]/);
    expect(await downloads[0]!.blob.text()).toBe("result");
  });
  it("enforces total byte quota before installing any picked handles", async () => {
    const files = new FileCapabilitySession({
      pick: async () => [
        new File(["0123456789"], "one"),
        new File(["0123456789"], "two"),
      ],
      download: async () => {},
      maxTotalBytes: 15,
    });
    await expect(
      files.pick({ accept: [], multiple: true }, new AbortController().signal),
    ).rejects.toMatchObject({ code: "FILE_QUOTA" });
    expect(files.usage().files).toBe(0);
  });
  it("revokes handles on disposal and rejects late picker results after abort", async () => {
    let resolve!: (files: File[]) => void;
    const files = new FileCapabilitySession({
      pick: () =>
        new Promise<File[]>((yes) => {
          resolve = yes;
        }),
      download: async () => {},
    });
    const controller = new AbortController(),
      pending = files.pick({ accept: [], multiple: false }, controller.signal);
    controller.abort();
    resolve([new File(["late"], "late.txt")]);
    await expect(pending).rejects.toThrow();
    expect(files.usage().files).toBe(0);
    files.dispose();
    await expect(
      files.createOutput({
        suggestedName: "x",
        mime: "text/plain",
        bytes: new ArrayBuffer(1),
      }),
    ).rejects.toMatchObject({ code: "INSTANCE_CLOSED" });
  });
  it("does not treat an input handle as an approved output download", async () => {
    const files = new FileCapabilitySession({
      pick: async () => [new File(["private"], "input.txt")],
      download: async () => {
        throw new Error("Must not download");
      },
    });
    const [input] = await files.pick(
      { accept: [], multiple: false },
      new AbortController().signal,
    );
    await expect(
      files.download(
        { handle: input!.handle, suggestedName: "copy.txt" },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "FILE_HANDLE_INVALID" });
  });
});
