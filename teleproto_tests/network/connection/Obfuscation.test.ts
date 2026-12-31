import { createCipheriv, createDecipheriv, createHash, type Decipher } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import * as Helpers from "../../../teleproto/Helpers";
import { Logger } from "../../../teleproto/extensions/Logger";
import { ConnectionTCPObfuscated, MTProxyTransport, type Connection, type SocketInterface } from "../../../teleproto/network";
import { ObfuscatedIO } from "../../../teleproto/network/connection";
import { ByteStream } from "../../../teleproto/network/transport/socket/ByteStream";

vi.mock("../../../teleproto/Helpers", async (original) => {
    const helpers = await original<typeof Helpers>();
    return { ...helpers, generateRandomBytes: vi.fn(helpers.generateRandomBytes) };
});

const random = vi.mocked(Helpers.generateRandomBytes);

afterEach(() => void random.mockReset());

const SECRET = Buffer.from("00112233445566778899aabbccddeeff", "hex");

class Server {
    readonly stream = new ByteStream();
    private heard = Buffer.alloc(0);
    private reader?: Decipher;

    constructor(private readonly secret: Buffer = Buffer.alloc(0)) {}

    get socket() {
        const { stream } = this;
        const hear = (data: Buffer) => this.hear(data);
        return class implements SocketInterface {
            async connect() {}
            async close() {}
            write = hear;
            read = (count: number) => stream.read(count);
            readExactly = (count: number) => stream.readExactly(count);
        };
    }

    get plain(): Buffer {
        const { header } = this;
        this.reader ??= createDecipheriv("aes-256-ctr", this.key(header.subarray(8, 40)), header.subarray(40, 56));
        return this.reader.update(this.heard);
    }

    say(packet: Buffer) {
        const reversed = Buffer.from(this.header).reverse();
        const length = Buffer.alloc(4);
        length.writeUInt32LE(packet.length);
        const writer = createCipheriv("aes-256-ctr", this.key(reversed.subarray(8, 40)), reversed.subarray(40, 56));
        this.stream.push(writer.update(Buffer.concat([length, packet])));
    }

    private get header(): Buffer {
        return this.heard.subarray(0, 64);
    }

    private hear(data: Buffer) {
        this.heard = Buffer.concat([this.heard, data]);
    }

    private key(part: Buffer): Buffer {
        return this.secret.length ? createHash("sha256").update(part).update(this.secret).digest() : part;
    }
}

const proxied = (secret: string) => new MTProxyTransport({ host: "10.0.0.1", port: 443, secret }).resolve().connection;

test.each<[string, typeof Connection, Buffer | undefined, number, boolean, string, number]>([
    ["directly", ConnectionTCPObfuscated, undefined, 2, false, "eeeeeeee", 2],
    ["for files on a test server", ConnectionTCPObfuscated, undefined, -2, true, "eeeeeeee", -10_002],
    ["through a proxy", proxied(SECRET.toString("hex")), SECRET, 4, false, "eeeeeeee", 4],
    ["through a proxy that wants padding", proxied(`dd${SECRET.toString("hex")}`), SECRET, 4, false, "dddddddd", 4],
])("the first 64 bytes name the framing and the data center, and hide everything after them (%s)", async (_name, ConnectionClass, secret, dcId, testServers, tag, id) => {
    const server = new Server(secret);
    const connection = new ConnectionClass({ ip: "10.0.0.1", port: 443, dcId, testServers, loggers: new Logger(), socket: server.socket });
    await connection.connect();
    const packet = Buffer.alloc(40, 1);
    await connection.send(packet);
    const { plain } = server;
    expect([plain.subarray(56, 60).toString("hex"), plain.readInt16LE(60)]).toEqual([tag, id]);
    const padding = plain.readUInt32LE(64) - packet.length;
    expect([plain.subarray(68, 108), plain.length - 108]).toEqual([packet, padding]);
    expect(tag === "dddddddd" ? padding < 16 : padding === 0).toBe(true);
    server.say(Buffer.alloc(72, 2));
    expect(await connection.recv()).toEqual(Buffer.alloc(72, 2));
    await connection.disconnect();
});

const FORBIDDEN = ["ef000001", "48454144", "504f5354", "47455420", "4f505449", "16030102", "dddddddd", "eeeeeeee"];

function draw(start: string): Buffer {
    return Buffer.concat([Buffer.from(start, "hex"), Buffer.alloc(64, 1)]).subarray(0, 64);
}

test("beginnings that look like another protocol are drawn again, but not behind the camouflage", async () => {
    const candidates = [...FORBIDDEN, "0101010100000000"].map(draw);
    const allowed = draw("16030101");
    const headerOf = async (fakeTls: boolean) => {
        random.mockReset();
        for (const candidate of [...candidates, allowed]) random.mockReturnValueOnce(Buffer.from(candidate));
        const { header } = await ObfuscatedIO.create({} as SocketInterface, { protocolTag: Buffer.alloc(4), dcId: 2, testServers: false, fakeTls });
        return [header.subarray(0, 8).toString("hex"), random.mock.calls.length];
    };
    expect(await headerOf(false)).toEqual(["1603010101010101", candidates.length + 1]);
    expect(await headerOf(true)).toEqual(["ef00000101010101", 1]);
});
