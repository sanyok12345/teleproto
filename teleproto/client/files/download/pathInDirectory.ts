import { fs } from "../../../platform";

const MAX_REMEMBERED = 1000;

const filesByPath = new Map<string, string>();

export function pathInDirectory(directory: string, name: string, extension: string, fileId: string): string {
    for (let copy = 0; ; copy++) {
        const path = fs.join(directory, `${name}${copy ? ` (${copy})` : ""}${extension}`);
        const known = filesByPath.get(path);
        if (known !== undefined && known !== fileId) continue;
        filesByPath.delete(path);
        filesByPath.set(path, fileId);
        if (filesByPath.size > MAX_REMEMBERED) filesByPath.delete(filesByPath.keys().next().value!);
        return path;
    }
}
