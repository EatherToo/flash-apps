import { useEffect } from "react";
import type { RefObject } from "react";
import type { AssistantRuntime } from "@assistant-ui/react";
import {
  createInputWriter,
  loadInputDraft,
  saveInputDraft,
} from "@flash/toolbox-core";
import type { InputDraft, InputAttachment } from "@flash/toolbox-contracts";
import type { Selection } from "../infrastructure/worker-contracts";
import { database } from "../infrastructure/app-context";
import { errorText } from "../infrastructure/browser-utils";
import { inputWriters } from "../input-persistence";
import { useProductUI } from "../ui-state";

interface Options {
  inputKey: string;
  runtime: AssistantRuntime;
  restoreInput: string;
  latest: RefObject<{ projectId?: string; selection: Selection | undefined }>;
  attachments: RefObject<Map<string, InputAttachment>>;
  restoredAttachments: RefObject<WeakMap<File, InputAttachment>>;
  inputRestoring: RefObject<boolean>;
  setInputReady(value: boolean): void;
  setFailure(value: string): void;
}
export function useComposerPersistence({
  inputKey,
  runtime,
  restoreInput,
  latest,
  attachments: refs,
  restoredAttachments,
  inputRestoring,
  setInputReady,
  setFailure,
}: Options) {
  useEffect(() => {
    let disposed = false,
      ready = false;
    let lastContent = "";
    const writer = createInputWriter<InputDraft>(
      (input) => saveInputDraft(database, input),
      400,
      (error) => {
        if (!disposed) setFailure(errorText(error));
      },
    );
    const previousWriter = inputWriters.get(inputKey);
    inputWriters.set(inputKey, writer);
    inputRestoring.current = true;
    setInputReady(false);
    void Promise.resolve(previousWriter?.flush())
      .then(() => loadInputDraft(database, restoreInput || inputKey))
      .then(async (stored) => {
        if (disposed) return;
        if (stored) {
          if (restoreInput) await runtime.thread.composer.reset();
          runtime.thread.composer.setText(stored.text);
          for (const image of stored.attachments) {
            const blob = await database.blobs.get(image.blobId);
            if (blob && !disposed) {
              const file = new File([blob.data], image.name, {
                type: image.mime,
              });
              restoredAttachments.current.set(file, image);
              await runtime.thread.composer.addAttachment(file);
            }
          }
        }
        if (disposed) return;
        ready = true;
        inputRestoring.current = false;
        if (!disposed) setInputReady(true);
      })
      .catch((error) => {
        if (!disposed) setFailure(errorText(error));
      });
    const unsubscribe = runtime.thread.composer.subscribe(() => {
      if (!ready || disposed || inputRestoring.current || useProductUI.getState().databaseOutdated)
        return;
      const state = runtime.thread.composer.getState(),
        selected = latest.current.selection;
      const attachments = state.attachments
        .map((image) => refs.current.get(image.id))
        .filter((image): image is InputAttachment => !!image);
      const signature = JSON.stringify([state.text, attachments, selected?.provider.id, selected?.model.id]);
      if (signature === lastContent) return;
      lastContent = signature;
      writer.schedule({
        id: inputKey,
        ...(latest.current.projectId
          ? { projectId: latest.current.projectId }
          : {}),
        text: state.text,
        attachments,
        providerId: selected?.provider.id ?? "",
        modelId: selected?.model.id ?? "",
        updatedAt: Date.now(),
      });
    });
    const flush = () => {
      void writer.flush().catch((error) => {
        if (!disposed) setFailure(errorText(error));
      });
    };
    const hidden = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", hidden);
    addEventListener("pagehide", flush);
    return () => {
      flush();
      void writer
        .flush()
        .then(() => {
          if (inputWriters.get(inputKey) === writer)
            inputWriters.delete(inputKey);
        })
        .catch(() => {});
      disposed = true;
      ready = false;
      inputRestoring.current = true;
      unsubscribe();
      document.removeEventListener("visibilitychange", hidden);
      removeEventListener("pagehide", flush);
    };
  }, [inputKey, runtime, restoreInput]);
}
