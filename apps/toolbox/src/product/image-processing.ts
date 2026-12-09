export async function resizeImageForModel(
  blob: Blob,
  signal?: AbortSignal,
): Promise<Blob> {
  signal?.throwIfAborted();
  const { default: pica } = await import("pica");
  const image = await createImageBitmap(blob, {
    imageOrientation: "from-image",
  });
  const ratio = Math.min(1, 2048 / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * ratio));
  canvas.height = Math.max(1, Math.round(image.height * ratio));
  try {
    signal?.throwIfAborted();
    const resizer = pica({ concurrency: 2, idle: 2000 });
    await resizer.resize(image, canvas);
    return await resizer.toBlob(canvas, "image/webp", 0.9);
  } finally {
    image.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}
