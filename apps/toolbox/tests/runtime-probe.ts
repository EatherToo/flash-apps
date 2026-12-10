import type { Page } from "@playwright/test";
export async function mountRuntimeProbe(
  page: Page,
  url = "http://localhost:5184/index.html",
) {
  await page.evaluate((url) => {
    const frame = document.createElement("iframe");
    frame.title = "Offline opaque runtime";
    frame.style.cssText =
      "position:fixed;top:100px;left:240px;width:600px;height:400px;z-index:9999;background:white";
    frame.sandbox.add("allow-scripts");
    frame.src = `${url}#nonce=offline-probe`;
    frame.addEventListener("load", () => {
      const instanceId = crypto.randomUUID();
      frame.dataset.bootstrapState = "loading";
      const channel = new MessageChannel();
      channel.port1.onmessage = (event) => {
        if (event.data?.type === "runtime.ready")
          channel.port1.postMessage({
            type: "runtime.mount",
            protocol: 2,
            instanceId,
            payload: {
              html: "<html><head></head><body><h1>Offline application</h1><button>Increment</button><output>0</output></body></html>",
              css: "body{font:16px system-ui}",
              javascript:
                "let count=0;document.querySelector('button').addEventListener('click',()=>{document.querySelector('output').textContent=String(++count)})",
              resources: [],
            },
          });
        if (event.data?.type === "runtime.loaded")
          frame.dataset.bootstrapState = "ready";
      };
      frame.contentWindow!.postMessage(
        {
          type: "flash.runtime.init",
          protocol: 2,
          nonce: "offline-probe",
          instanceId,
        },
        "*",
        [channel.port2],
      );
    });
    document.body.append(frame);
  }, url);
  return page.getByTitle("Offline opaque runtime");
}
