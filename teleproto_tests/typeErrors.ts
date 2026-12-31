import { fileURLToPath } from "node:url";
import ts from "typescript";

export const root = fileURLToPath(new URL("../", import.meta.url));

export function typeErrors({ fileNames, options }: ts.ParsedCommandLine): string[] {
    const faults = ts.getPreEmitDiagnostics(ts.createProgram(fileNames, options));
    return faults.map(({ file, messageText }) => `${file?.fileName.replace(root, "")}: ${ts.flattenDiagnosticMessageText(messageText, "\n")}`);
}
