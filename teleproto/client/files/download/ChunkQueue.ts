import type { Buffer } from "../../../platform";
import type { PartSink } from "./FileDownloader";

export class ChunkQueue implements PartSink {
    private readonly chunks = new Map<number, Buffer>();
    private wake?: () => void;
    private isEnded = false;
    private failure?: unknown;

    constructor(private start: number) {}

    get position(): number {
        return this.start;
    }

    write(offset: number, data: Buffer) {
        this.chunks.set(offset, data);
        this.wake?.();
    }

    end(failure?: unknown) {
        this.isEnded = true;
        this.failure = failure;
        this.wake?.();
    }

    async next(): Promise<Buffer | undefined> {
        for (;;) {
            const chunk = this.chunks.get(this.start);
            if (chunk) {
                this.chunks.delete(this.start);
                this.start += chunk.length;
                return chunk;
            }
            if (this.failure) throw this.failure;
            if (this.isEnded) return undefined;
            await new Promise<void>((resolve) => (this.wake = resolve));
        }
    }
}
