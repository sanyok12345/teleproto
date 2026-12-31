import { Buffer } from "../../../platform";
import { ByteQueue, ByteStream, SocketClosedError } from "../socket/ByteStream";
import type { SocketInterface } from "../socket/types";
import type { RelaySession } from "./RelaySession";

const WINDOW = 4 * 1024 * 1024;
const MAX_CREDIT = 0xffffffff;

export const relayClosed = () => new SocketClosedError("WEB proxy connection closed");

export class RelaySocket implements SocketInterface {
    id = 0;
    isOpen = false;
    isAnswered = false;
    unreturned = 0;
    private readonly incoming = new ByteStream();
    private readonly outgoing = new ByteQueue();
    private sendCredit = WINDOW;
    private receiveCredit = WINDOW;
    private session?: RelaySession;

    constructor(private readonly currentSession: () => RelaySession) {}

    get lastDataAt() {
        return this.incoming.lastDataAt;
    }

    get bytesAt() {
        return this.incoming.bytesAt;
    }

    get isClosed(): boolean {
        return this.incoming.closed;
    }

    get canSend(): boolean {
        return this.isOpen && this.sendCredit > 0 && this.outgoing.bytes > 0;
    }

    async connect(_port: number, _ip: string, _testServers?: boolean) {
        if (this.session || this.isClosed) throw new Error("WEB proxy socket cannot be reused");
        this.session = this.currentSession();
        try {
            await this.session.open(this);
        } catch (error) {
            await this.close();
            throw error;
        }
    }

    async read(n: number): Promise<Buffer> {
        const data = await this.incoming.read(n);
        this.unreturned += data.length;
        if (data.length && !this.isClosed) this.session!.returnWindow(this);
        return data;
    }

    async readExactly(n: number): Promise<Buffer> {
        const parts: Buffer[] = [];
        let left = n;
        do {
            const part = await this.read(left);
            parts.push(part);
            left -= part.length;
        } while (left > 0);
        return parts.length === 1 ? parts[0] : Buffer.concat(parts);
    }

    write(data: Buffer) {
        if (!this.isOpen || this.isClosed) throw relayClosed();
        this.outgoing.push(Buffer.from(data));
        this.session!.wake();
    }

    async close() {
        this.session?.leave(this);
        this.end(relayClosed());
        await this.session?.ended;
    }

    end(reason: Error) {
        this.incoming.end(reason);
        this.outgoing.clear();
    }

    receive(data: Buffer) {
        if (data.length > this.receiveCredit) throw new Error("WEB proxy receive window exceeded");
        this.receiveCredit -= data.length;
        this.isAnswered = true;
        this.incoming.push(data);
    }

    allow(bytes: number) {
        this.sendCredit = Math.min(this.sendCredit + bytes, MAX_CREDIT);
    }

    takeOutgoing(limit: number): Buffer {
        const data = this.outgoing.take(Math.min(limit, this.sendCredit));
        this.sendCredit -= data.length;
        return data;
    }

    takeUnreturned(): number {
        const bytes = this.unreturned;
        this.receiveCredit += bytes;
        this.unreturned = 0;
        return bytes;
    }
}
