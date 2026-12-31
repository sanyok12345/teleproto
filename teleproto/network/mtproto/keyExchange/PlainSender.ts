import type { Logger } from "../../../extensions/Logger";
import { InvalidBufferError, SecurityError } from "../../../errors";
import { Buffer, crypto } from "../../../platform";
import type { Api } from "../../../tl";
import { Reader } from "../../../tl/binary/Reader";
import type { Connection } from "../../connection/Connection";

const HEADER_SIZE = 20;
const BLOCK_SIZE = 16;
const MAX_EXTRA_BLOCKS = 16;

function randomPadding(length: number): Buffer {
    const toBlockEnd = (BLOCK_SIZE - (length % BLOCK_SIZE)) % BLOCK_SIZE;
    return crypto.randomBytes(toBlockEnd + BLOCK_SIZE * crypto.randomInt(MAX_EXTRA_BLOCKS));
}

export class PlainSender {
    constructor(
        private readonly connection: Connection,
        private readonly log?: Logger,
        private readonly msgId = 0
    ) {}

    async send(request: Api.AnyRequest): Promise<unknown> {
        const answer = await this.ask(request);
        try {
            return new Reader(answer).tgReadObject();
        } catch (error) {
            throw new SecurityError(`Plain answer cannot be read: ${error}`);
        }
    }

    async ask(request: Api.AnyRequest): Promise<Buffer> {
        this.log?.debug(`Sending ${request.className} without encryption`);
        const data = request.getBytes();
        const body = Buffer.concat([data, randomPadding(data.length)]);
        const header = Buffer.alloc(HEADER_SIZE);
        header.writeInt32LE(this.msgId, 8);
        header.writeInt32LE(body.length, 16);
        await this.connection.send(Buffer.concat([header, body]));
        const packet = await this.connection.recv();
        if (packet.length < HEADER_SIZE || packet.readBigInt64LE(0) !== 0n) throw new InvalidBufferError(packet);
        return packet.subarray(HEADER_SIZE);
    }
}
