import { randomBytes } from "node:crypto";
import { closeSync, fchmodSync, fchownSync, fsyncSync, openSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, type Stats } from "node:fs";

function keepAccess(file: number, { uid, gid, mode }: Stats): void {
    try {
        fchownSync(file, uid, gid);
    } catch {}
    try {
        fchmodSync(file, mode);
    } catch {}
}

function writeDraft(path: string, text: string, durable: boolean, previous?: Stats): void {
    const file = openSync(path, "w", previous?.mode);
    try {
        if (previous) keepAccess(file, previous);
        writeFileSync(file, text);
        if (durable) fsyncSync(file);
    } finally {
        closeSync(file);
    }
}

export function replaceFile(path: string, text: string, durable: boolean): void {
    const previous = statSync(path, { throwIfNoEntry: false });
    const target = previous ? realpathSync(path) : path;
    const draft = `${target}.${randomBytes(4).toString("hex")}`;
    try {
        writeDraft(draft, text, durable, previous);
        renameSync(draft, target);
    } catch (error) {
        rmSync(draft, { force: true });
        throw error;
    }
}
