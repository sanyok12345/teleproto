import type { Buffer } from "../../../platform";

export interface NamedBlob {
    name: string;
    size: number;
    arrayBuffer(): Promise<ArrayBuffer>;
}

export function isNamedBlob(value: unknown): value is NamedBlob {
    return (
        typeof value === "object" &&
        value !== null &&
        typeof (value as NamedBlob).arrayBuffer === "function" &&
        typeof (value as NamedBlob).name === "string" &&
        typeof (value as NamedBlob).size === "number"
    );
}

/** A file to upload: one on the disk or one in memory. */
export class CustomFile {
    /** The name of the file as it is shown in Telegram. */
    name: string;
    /** The exact size of the file in bytes. */
    size: number;
    /** The full path of the file on the disk. Leave it empty to use a buffer instead. */
    path: string;
    /** The content of a file without a path. */
    buffer?: Buffer;

    constructor(name: string, size: number, path: string, buffer?: Buffer) {
        this.name = name;
        this.size = size;
        this.path = path;
        this.buffer = buffer;
    }
}
