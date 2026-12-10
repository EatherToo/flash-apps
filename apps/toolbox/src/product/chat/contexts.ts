import { createContext } from "react";

export const ExecutionProjectContext = createContext<string | undefined>(
  undefined,
);
export const ImageContext = createContext<Map<string, string>>(new Map());
export const AnnotationContext = createContext<((id: string, blob: Blob) => Promise<void>) | undefined>(undefined);
