/** Pinned local library sources, notices and content-addressed locks. */
import papaSource from "papaparse/papaparse.min.js?raw";
import papaLicense from "papaparse/LICENSE?raw";
import { sha256 } from "@flash/toolbox-contracts";
import type { LibraryLock } from "@flash/toolbox-contracts";

export interface ApprovedLibrary extends LibraryLock {
  source: string;
  license: string;
  documentation: string;
}
let registry: Promise<ApprovedLibrary[]> | undefined;
export function approvedLibraries(): Promise<ApprovedLibrary[]> {
  return (registry ??= (async () => {
    const source = `const module={exports:{}};const exports=module.exports;function require(name){throw new Error("Node modules are unavailable: "+name)};\n${papaSource}\nexport default module.exports;`;
    return [
      {
        alias: "@flash/lib/csv",
        packageName: "papaparse",
        version: "5.7.1",
        artifactHash: await sha256(source),
        source,
        license: papaLicense,
        documentation:
          "import Papa from '@flash/lib/csv'; Papa.parse(text,{header:true,skipEmptyLines:true}) returns {data,errors,meta}. Papa.unparse(rows,{escapeFormulae:true}) creates CSV. Only local text is permitted; do not use download:true, remote URLs, Node streams or worker:true. Use the app's file capability to read local files.",
      },
    ];
  })());
}
