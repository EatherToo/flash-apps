import type { Plugin } from "vite";
import { randomUUID } from "node:crypto";
// Deterministic local gateway for end-to-end tests. Never registered in production.
export function verificationProvider(): Plugin {
  return {
    name: "local-verification-provider",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const path = req.url?.split("?")[0];
        if (!path?.startsWith("/__verification/provider/v1/")) {
          next();
          return;
        }
        if (req.headers.authorization !== "Bearer test-key") {
          res.statusCode = 401;
          res.end("Verification key required");
          return;
        }
        if (path.endsWith("/models")) {
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
          return;
        }
        const responses = path.endsWith("/responses");
        if (
          (!path.endsWith("/chat/completions") && !responses) ||
          req.method !== "POST"
        ) {
          res.statusCode = 404;
          res.end();
          return;
        }
        let body = "";
        for await (const chunk of req) {
          body += String(chunk);
          if (body.length > 1024 * 1024) {
            res.statusCode = 413;
            res.end();
            return;
          }
        }
        try {
          const request = JSON.parse(body) as {
            input?: Array<any>;
            messages: Array<{
              role: string;
              content: string;
              tool_call_id?: string;
              tool_calls?: Array<{ id: string; function: { name: string } }>;
            }>;
          };
          if (responses) {
            const calls = new Map<string, string>();
            request.messages = (request.input ?? []).flatMap((item) => {
              if (item.type === "function_call") {
                calls.set(item.call_id, item.name);
                return [
                  {
                    role: "assistant",
                    content: "",
                    tool_calls: [
                      { id: item.call_id, function: { name: item.name } },
                    ],
                  },
                ];
              }
              if (item.type === "function_call_output")
                return [
                  {
                    role: "tool",
                    content:
                      typeof item.output === "string"
                        ? item.output
                        : JSON.stringify(item.output),
                    tool_call_id: item.call_id,
                  },
                ];
              if (item.role)
                return [
                  {
                    role: item.role,
                    content:
                      typeof item.content === "string"
                        ? item.content
                        : (item.content ?? [])
                            .filter(
                              (part: any) =>
                                part.type === "input_text" ||
                                part.type === "output_text",
                            )
                            .map((part: any) => part.text)
                            .join("\n"),
                  },
                ];
              return [];
            });
          }
          const messages = request.messages,
            last = messages.at(-1);
          if (
            String(
              messages.filter((message) => message.role === "user").at(-1)
                ?.content,
            ).includes("慢速")
          ) {
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
          const lastCall = messages
            .slice(0, -1)
            .reverse()
            .flatMap((message) => message.tool_calls ?? [])
            .find((call) => call.id === last?.tool_call_id);
          const manifest = {
            formatVersion: 1,
            name: "待办应用",
            description: "真实 SDK 生成与隔离运行验证",
            entry: "index.html",
            script: "main.js",
            stylesheet: "style.css",
            runtimeProtocolVersion: 2,
            capabilities: ["appData.read", "appData.write"],
            dataSchemaVersion: 1,
          };
          const files = [
            { path: "app.manifest.json", content: JSON.stringify(manifest) },
            {
              path: "index.html",
              content:
                "<!doctype html><html lang='zh-CN'><head><meta charset='UTF-8'></head><body><main><h1>真实生成的待办应用</h1><input aria-label='任务内容'><button>添加任务</button><ul></ul></main></body></html>",
            },
            {
              path: "style.css",
              content:
                "body{font:16px system-ui;padding:28px;color:#24242d}main{max-width:600px;margin:auto}input,button{padding:10px;border:1px solid #ccc;border-radius:8px;margin-right:8px}li{padding:8px}",
            },
            {
              path: "main.js",
              content: `import Papa from '@flash/lib/csv';import {flash} from '@flash/runtime';document.querySelector('h1').dataset.csv=String(Papa.parse('a,b\\n1,2').data.length);document.querySelector('h1').dataset.request=${JSON.stringify(messages.filter((message) => message.role === "user").at(-1)?.content ?? "")};let row=null;const list=document.querySelector('ul');function render(){list.replaceChildren();for(const task of row?.value??[]){const item=document.createElement('li');item.textContent=task;list.append(item);}}flash.data.get('tasks').then(value=>{row=value;render();document.querySelector('h1').dataset.ready='true';});document.querySelector('button').addEventListener('click',async()=>{const input=document.querySelector('input');if(!input.value.trim())return;const tasks=[...(row?.value??[]),input.value];const saved=await flash.data.set({key:'tasks',value:tasks,expectedRevision:row?.revision??null,operationId:crypto.randomUUID()});row={value:tasks,revision:saved.revision};input.value='';render();});`,
            },
          ];
          if (
            String(
              messages.filter((message) => message.role === "user").at(-1)
                ?.content,
            ).includes("工具失败回归")
          ) {
            files.find((file) => file.path === "main.js")!.content =
              "import forbidden from 'https://untrusted.example/not-allowed.js';";
          }
          let name = "list_files",
            args: unknown = {};
          if (
            last?.role === "tool" &&
            lastCall?.function.name === "list_files"
          ) {
            name = "write_files";
            args = {
              expectedRevision: JSON.parse(last.content).revision,
              files,
            };
          } else if (
            last?.role === "tool" &&
            lastCall?.function.name === "write_files"
          )
            name = "check_app";
          else if (
            last?.role === "tool" &&
            lastCall?.function.name === "check_app"
          )
            name = "preview_app";
          else if (
            last?.role === "tool" &&
            lastCall?.function.name === "preview_app"
          )
            name = "";
          res.setHeader("content-type", "text/event-stream");
          res.setHeader("cache-control", "no-store");
          if (responses) {
            const slowExecution = String(
              request.messages
                .filter((message) => message.role === "user")
                .at(-1)?.content,
            ).includes("流式展示回归");
            const emit = (event: unknown) =>
              res.write(`data: ${JSON.stringify(event)}\n\n`);
            const reasoning = {
              type: "reasoning",
              id: `rs_${randomUUID()}`,
              summary: [
                {
                  type: "summary_text",
                  text: "先检查当前工作区，再更新应用文件并验证预览。",
                },
              ],
              encrypted_content: "opaque-private-fixture",
            };
            emit({
              type: "response.reasoning_summary_text.delta",
              item_id: reasoning.id,
              summary_index: 0,
              delta: reasoning.summary[0]!.text,
            });
            if (slowExecution)
              await new Promise((resolve) => setTimeout(resolve, 600));
            emit({
              type: "response.output_item.done",
              output_index: 1,
              item: reasoning,
            });
            if (name) {
              const id = randomUUID(),
                item = {
                  type: "function_call",
                  id: `fc_${id}`,
                  call_id: `call_${id}`,
                  name,
                  arguments: JSON.stringify(args),
                };
              emit({
                type: "response.output_item.added",
                output_index: 0,
                item: { ...item, arguments: "" },
              });
              emit({
                type: "response.function_call_arguments.delta",
                item_id: item.id,
                output_index: 0,
                delta:
                  slowExecution && name === "write_files"
                    ? item.arguments.slice(0, 300)
                    : item.arguments,
              });
              if (slowExecution && name === "write_files") {
                await new Promise((resolve) => setTimeout(resolve, 1200));
                emit({
                  type: "response.function_call_arguments.delta",
                  item_id: item.id,
                  output_index: 0,
                  delta: item.arguments.slice(300),
                });
              }
              emit({
                type: "response.output_item.done",
                output_index: 0,
                item,
              });
              emit({
                type: "response.completed",
                response: {
                  status: "completed",
                  output: [reasoning, item],
                  usage: { input_tokens: 30, output_tokens: 20 },
                },
              });
            } else {
              emit({
                type: "response.output_text.delta",
                delta: "应用已生成，草稿尚未发布。",
              });
              emit({
                type: "response.completed",
                response: {
                  status: "completed",
                  output: [reasoning],
                  usage: { input_tokens: 30, output_tokens: 20 },
                },
              });
            }
            res.end();
            return;
          }
          if (name) {
            res.write(
              `data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: randomUUID(), type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] })}\n\n`,
            );
            res.write(
              `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 30, completion_tokens: 20 } })}\n\n`,
            );
          } else {
            res.write(
              `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "应用已生成，草稿尚未发布。" }, finish_reason: null }] })}\n\n`,
            );
            res.write(
              `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 30, completion_tokens: 20 } })}\n\n`,
            );
          }
          res.end("data: [DONE]\n\n");
        } catch (error) {
          res.statusCode = 500;
          res.end(String(error));
        }
      });
    },
  };
}
