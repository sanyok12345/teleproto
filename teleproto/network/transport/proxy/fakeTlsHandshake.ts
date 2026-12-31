import { Buffer, crypto } from "../../../platform";
import type { SocketInterface } from "../socket/types";
import { RANDOM_LENGTH, RANDOM_OFFSET, buildClientHello } from "./clientHello";
import { MAX_DOMAIN_LENGTH } from "./proxySecret";

const TIME_OFFSET = RANDOM_LENGTH - 4;
const RANDOM_END = RANDOM_OFFSET + RANDOM_LENGTH;
const SERVER_HELLO = Buffer.from([0x16, 0x03, 0x03]);
const SERVER_DATA = Buffer.from([0x14, 0x03, 0x03, 0x00, 0x01, 0x01, 0x17, 0x03, 0x03]);

function sign(hello: Buffer, key: Buffer, serverTime: number): Buffer {
    const random = crypto.hmac("sha256", key, hello);
    random.writeInt32LE(random.readInt32LE(TIME_OFFSET) ^ Math.floor(serverTime), TIME_OFFSET);
    random.copy(hello, RANDOM_OFFSET);
    return random;
}

async function readPart(socket: SocketInterface, prefix: Buffer): Promise<Buffer> {
    const head = await socket.readExactly(prefix.length + 2);
    if (!head.subarray(0, prefix.length).equals(prefix)) throw new Error("FakeTLS: first part of response to hello is invalid");
    return Buffer.concat([head, await socket.readExactly(head.readUInt16BE(prefix.length))]);
}

export async function fakeTlsHandshake(socket: SocketInterface, key: Buffer, domain: Buffer, serverTime: number) {
    const hello = buildClientHello(domain.subarray(0, MAX_DOMAIN_LENGTH));
    const random = sign(hello, key, serverTime);
    socket.write(hello);
    const answer = Buffer.concat([await readPart(socket, SERVER_HELLO), await readPart(socket, SERVER_DATA)]);
    const signature = Buffer.from(answer.subarray(RANDOM_OFFSET, RANDOM_END));
    answer.fill(0, RANDOM_OFFSET, RANDOM_END);
    const expected = crypto.createHmac("sha256", key).update(random).update(answer).digest();
    if (!expected.equals(signature)) throw new Error("FakeTLS: response hash mismatch");
    if (socket.unreadBytes) throw new Error("FakeTLS: the proxy has sent too much data");
}
