import { Api } from "../../../tl";
import { Buffer, crypto } from "../../../platform";

interface BlockHash {
    limit: number;
    hash: Buffer;
}

export class CdnHashMismatchError extends Error {
    constructor(offset: number) {
        super(`CDN file hash mismatch at offset ${offset}`);
        this.name = "CdnHashMismatchError";
    }
}

export class CdnSource {
    readonly dcId: number;
    readonly fileToken: Buffer;
    private readonly key: Buffer;
    private readonly iv: Buffer;
    private readonly hashes = new Map<number, BlockHash>();
    private fetching?: Promise<void>;

    constructor(
        redirect: Api.upload.FileCdnRedirect,
        private readonly fetchHashes: (offset: number) => Promise<Api.TypeFileHash[]>
    ) {
        this.dcId = redirect.dcId;
        this.fileToken = redirect.fileToken;
        this.key = redirect.encryptionKey;
        this.iv = redirect.encryptionIv;
        this.addHashes(redirect.fileHashes);
    }

    addHashes(hashes: Api.TypeFileHash[]) {
        for (const { offset, limit, hash } of hashes) {
            if (limit > 0) this.hashes.set(offset.toJSNumber(), { limit, hash: Buffer.from(hash) });
        }
    }

    decrypt(offset: number, data: Buffer): Buffer {
        const iv = Buffer.from(this.iv);
        iv.writeUInt32BE((offset / 16) >>> 0, 12);
        const cipher = crypto.aesCtr(this.key, iv);
        try {
            return cipher.update(data);
        } finally {
            cipher.dispose();
        }
    }

    async verify(offset: number, data: Buffer): Promise<void> {
        for (let position = 0; position < data.length; ) {
            const { limit, hash } = await this.hashAt(offset + position);
            const block = data.subarray(position, position + limit);
            if (!crypto.hash("sha256", block).equals(hash)) throw new CdnHashMismatchError(offset + position);
            position += limit;
        }
    }

    private async hashAt(offset: number): Promise<BlockHash> {
        while (!this.hashes.has(offset) && this.fetching) await this.fetching;
        if (!this.hashes.has(offset)) {
            this.fetching = this.fetchHashes(offset)
                .then((hashes) => this.addHashes(hashes))
                .finally(() => (this.fetching = undefined));
            await this.fetching;
        }
        const known = this.hashes.get(offset);
        if (!known) throw new Error(`Telegram returned no CDN hash for offset ${offset}`);
        return known;
    }
}
