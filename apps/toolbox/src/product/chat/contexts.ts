import { createContext } from "react";

export const ExecutionProjectContext = createContext<string | undefined>(
  undefined,
);
export const ImageContext = createContext<Map<string, string>>(new Map());
