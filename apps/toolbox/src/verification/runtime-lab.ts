import * as esbuild from "esbuild-wasm";
import wasmUrl from "esbuild-wasm/esbuild.wasm?url";
import {
  ToolboxDatabase,
  acquireEditor,
  createProject,
  readSnapshot,
  setDraftLibraries,
  storeArtifact,
} from "@flash/toolbox-core";
import { compileArtifact } from "@flash/toolbox-core/artifact";
import { mountRuntime } from "@flash/toolbox-core/runtime";
import type { Artifact } from "@flash/toolbox-contracts";
import { approvedLibraries } from "../../../../packages/toolbox-core/src/libraries";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { AppFrame } from "../product/AppFrame";

export async function startRuntimeLab(root: HTMLElement) {
  root.innerHTML = "<h1>Runtime verification</h1>";
  const controls = document.createElement("div"),
    container = document.createElement("div"),
    status = document.createElement("p");
  container.style.cssText = "height:500px;width:100%";
  status.setAttribute("role", "status");
  root.append(controls, status, container);
  const db = new ToolboxDatabase(`flash-runtime-lab-${crypto.randomUUID()}`);
  let runtime: Awaited<ReturnType<typeof mountRuntime>> | undefined;
  let reactRoot: Root | undefined;
  let current: Artifact | undefined,
    namespace = "";
  const initialized = esbuild.initialize({ wasmURL: wasmUrl, worker: false });
  const mount = async () => {
    runtime?.dispose();
    reactRoot?.unmount();
    reactRoot = undefined;
    if (current!.manifest.capabilities.includes("files.pick")) {
      reactRoot = createRoot(container);
      reactRoot.render(
        createElement(AppFrame, { artifact: current!, namespace, db }),
      );
      return;
    }
    runtime = await mountRuntime(db, {
      container,
      runtimeUrl: "http://localhost:5174",
      artifact: current!,
      dataNamespace: namespace,
      computeTimeoutMs: 2000,
      onEvent: (event) => {
        if (event.type === "error")
          status.textContent = event.message ?? "error";
        if (event.type === "loaded") status.textContent = "Loaded";
        if (event.type === "compute-started") stop.disabled = false;
        if (event.type === "compute-ended") stop.disabled = true;
      },
    });
    await runtime.loaded;
  };
  function button(name: string, action: () => Promise<void> | void) {
    const el = document.createElement("button");
    el.textContent = name;
    el.style.margin = "12px";
    el.onclick = () => {
      void Promise.resolve(action()).catch((error) => {
        status.textContent = String(error);
      });
    };
    controls.append(el);
    return el;
  }
  async function fixture(
    mode: "normal" | "csv" | "broken" | "compute" | "compute-timeout" | "files",
  ) {
    await initialized;
    const manifest = {
      formatVersion: 1,
      name: "Generated fixture",
      description: "Actual sandbox fixture",
      entry: "index.html",
      script: "main.js",
      stylesheet: "style.css",
      runtimeProtocolVersion: 1,
      capabilities: ["appData.read", "appData.write"],
      dataSchemaVersion: 1,
    };
    if (mode.startsWith("compute")) manifest.capabilities = ["compute.run"];
    if (mode === "files")
      manifest.capabilities = ["files.pick", "files.download"];
    const code =
      mode === "files"
        ? `import {flash} from '@flash/runtime';const button=document.querySelector('button');button.textContent='Choose source';button.onclick=async()=>{const files=await flash.files.pick({accept:['text/csv'],multiple:false});if(files[0]){await flash.files.read(files[0].handle);document.querySelector('h2').textContent='File: '+files[0].name;}};const download=document.createElement('button');download.textContent='Create download';document.body.append(download);download.onclick=async()=>{const output=await flash.files.createOutput({suggestedName:'result.txt',mime:'text/plain',bytes:new TextEncoder().encode('result').buffer});await flash.files.download({handle:output.handle,suggestedName:'result.txt'});};`
        : mode.startsWith("compute")
          ? `import {flash} from '@flash/runtime';document.querySelector('button').textContent='Run calculation';document.querySelector('button').onclick=async()=>{try{const result=await flash.compute.run({entry:'compute/task.js',args:{a:6,b:7,loop:${mode === "compute-timeout"}},operationId:crypto.randomUUID()});document.querySelector('h2').textContent='Computed: '+result.value;}catch(error){document.querySelector('h2').textContent='Stopped: '+error.code;}};`
          : mode === "broken"
            ? "throw new Error('fixture failure')"
            : mode === "csv"
              ? "import Papa from '@flash/lib/csv';document.querySelector('main').textContent='CSV result: '+Papa.parse('name\\n林小雨',{header:true}).data[0].name;"
              : `import {flash} from '@flash/runtime';
       const title=document.querySelector('h2');
       flash.data.get('value').then(row=>{if(row)title.textContent='Restored value '+row.value;});
       document.querySelector('button').onclick=async()=>{
         const old=await flash.data.get('value');
         const result=await flash.data.set({key:'value',value:42,expectedRevision:old?.revision??null,operationId:crypto.randomUUID()});
         title.textContent='Saved revision '+result.revision;
       };`;
    const project = await createProject(db, {
      name: "Fixture",
      files: {
        "app.manifest.json": JSON.stringify(manifest),
        "index.html":
          "<!doctype html><html><head><meta charset='utf-8'></head><body><main><h2>Generated app ready</h2><button>Save local value</button></main></body></html>",
        "main.js": code,
        "style.css":
          "body{font:16px system-ui;padding:24px}button{padding:10px}",
        ...(mode.startsWith("compute")
          ? {
              "compute/task.js":
                "export function run(args){if(args.loop)while(true){};return args.a*args.b;}",
            }
          : {}),
      },
    });
    const lease = await acquireEditor(db, project.id);
    if (mode === "csv") {
      const lib = (await approvedLibraries())[0]!;
      await setDraftLibraries(
        db,
        lease,
        (await readSnapshot(db, project.id)).draft.revision,
        [
          {
            alias: lib.alias,
            packageName: lib.packageName,
            version: lib.version,
            artifactHash: lib.artifactHash,
          },
        ],
      );
    }
    const result = await compileArtifact(
      await readSnapshot(db, project.id),
      esbuild,
    );
    await storeArtifact(db, result.artifact, result.report);
    await lease.release();
    current = result.artifact;
    namespace = `published:${project.id}:schema:1`;
    await mount();
  }
  button("Run fixture", () => fixture("normal"));
  button("Run CSV fixture", () => fixture("csv"));
  button("Run broken fixture", () => fixture("broken"));
  button("Run compute fixture", () => fixture("compute"));
  button("Run compute-timeout fixture", () => fixture("compute-timeout"));
  button("Run files fixture", () => fixture("files"));
  const stop = button("Stop calculation", () => runtime?.cancelComputations());
  stop.disabled = true;
  button("Reload runtime", mount);
  button("Dispose runtime", () => {
    runtime?.dispose();
    reactRoot?.unmount();
    reactRoot = undefined;
    status.textContent = "Disposed";
  });
}
