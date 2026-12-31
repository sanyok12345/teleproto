import { Buffer } from "../../../platform";
import { ByteQueue } from "../socket/ByteStream";
import { lastBytesAt, type SocketInterface } from "../socket/types";
import { u16 } from "./clientHello";

const APPLICATION_DATA = Buffer.from([0x17, 0x03, 0x03]);
const CHANGE_CIPHER_SPEC = Buffer.from([0x14, 0x03, 0x03, 0x00, 0x01, 0x01]);
const RECORD_HEAD = 5;
const MAX_RECORD_BODY = 2878;

export class FakeTlsSocket implements SocketInterface {
    private readonly incoming = new ByteQueue();
    private hasWritten = false;
    private firstBytes?: Buffer;

    constructor(private readonly inner: SocketInterface) {}

    get lastDataAt() {
        return this.inner.lastDataAt;
    }

    get bytesAt() {
        return lastBytesAt(this.inner);
    }

    get isClosed() {
        return this.inner.isClosed;
    }

    async connect() {
        throw new Error("FakeTLS: wraps an already connected socket");
    }

    begin(bytes: Buffer) {
        this.firstBytes = bytes;
    }

    write(packet: Buffer) {
        const data = this.firstBytes ? Buffer.concat([this.firstBytes, packet]) : packet;
        const records: Buffer[] = this.hasWritten ? [] : [CHANGE_CIPHER_SPEC];
        this.firstBytes = undefined;
        this.hasWritten = true;
        for (let offset = 0; offset < data.length; offset += MAX_RECORD_BODY) {
            const body = data.subarray(offset, offset + MAX_RECORD_BODY);
            records.push(APPLICATION_DATA, u16(body.length), body);
        }
        this.inner.write(Buffer.concat(records));
    }

    read(n: number): Promise<Buffer> {
        return this.readExactly(n);
    }

    async readExactly(n: number): Promise<Buffer> {
        while (this.incoming.bytes < n) {
            const head = await this.inner.readExactly(RECORD_HEAD);
            if (!head.subarray(0, 3).equals(APPLICATION_DATA)) await this.ignoreRest();
            this.incoming.push(await this.inner.readExactly(head.readUInt16BE(3)));
        }
        return this.incoming.take(n);
    }

    private async ignoreRest(): Promise<never> {
        while ((await this.inner.read(MAX_RECORD_BODY)).length);
        throw new Error("FakeTLS: the connection ended after an unreadable record");
    }

    close(): Promise<void> {
        return this.inner.close();
    }
}
