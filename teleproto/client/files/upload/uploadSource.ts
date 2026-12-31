import type { FileLike } from "../../../define";
import { Buffer, fs } from "../../../platform";
import { CustomFile, isNamedBlob, type NamedBlob } from "./CustomFile";
import type { UploadSource } from "./uploadRegistry";

export async function toUploadable(file: FileLike): Promise<NamedBlob | CustomFile | undefined> {
    if (typeof file === "string") return new CustomFile(fs.basename(file), await fs.size(file), file);
    if (isNamedBlob(file) || file instanceof CustomFile) return file;
    if (!Buffer.isBuffer(file)) return undefined;
    const { name } = file as { name?: unknown };
    return new CustomFile(typeof name === "string" ? name : "unnamed", file.length, "", file);
}

export async function fingerprint(file: NamedBlob | CustomFile): Promise<string | undefined> {
    return file instanceof CustomFile && file.path ? fs.fingerprint(file.path).catch(() => undefined) : undefined;
}

async function openFile(path: string, size: number): Promise<UploadSource> {
    const handle = await fs.open(path, "r");
    return {
        async read(offset, length) {
            const buffer = Buffer.allocUnsafe(length);
            for (let read = 0; read < length; ) {
                const { bytesRead } = await handle.read(buffer, read, length - read, offset + read);
                if (!bytesRead) throw new Error(`${path} ended at ${offset + read} bytes, expected ${size}`);
                read += bytesRead;
            }
            return buffer;
        },
        close: () => handle.close(),
    };
}

async function contentOf(file: NamedBlob | CustomFile): Promise<Buffer> {
    if (file instanceof CustomFile) return file.buffer ? Buffer.from(file.buffer) : fs.readFile(file.path);
    if (!isNamedBlob(file)) throw new Error(`Could not create buffer from file ${file}`);
    const shared = Buffer.from(await file.arrayBuffer());
    return Buffer.from(shared);
}

const nothingToClose = async () => {};

export async function openUploadSource(file: NamedBlob | CustomFile, size: number, maxBufferSize: number): Promise<UploadSource> {
    const isLarge = size > maxBufferSize;
    if (isLarge && file instanceof CustomFile && file.path) return openFile(file.path, size);
    if (isLarge && file instanceof Blob) {
        const read = async (offset: number, length: number) => Buffer.from(await file.slice(offset, offset + length).arrayBuffer());
        return { read, close: nothingToClose };
    }
    const content = await contentOf(file);
    return { read: async (offset, length) => content.subarray(offset, offset + length), close: nothingToClose };
}
