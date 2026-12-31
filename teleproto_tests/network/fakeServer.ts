import { createHash } from "node:crypto";
import { vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import type { TelegramClientParams } from "../../teleproto/client/TelegramBaseClient";
import { AuthKey } from "../../teleproto/crypto/AuthKey";
import { IGE } from "../../teleproto/crypto/IGE";
import type { Connection } from "../../teleproto/network/connection";
import { MemorySession } from "../../teleproto/sessions";
import { GZIPPacked, MessageContainer, RPCResult, TLMessage } from "../../teleproto/tl/core";
import { Reader } from "../../teleproto/tl/binary/Reader";
import { Writer } from "../../teleproto/tl/binary/Writer";

const KEY = Buffer.alloc(256, 42);
const KEY_HASH = createHash("sha1").update(KEY).digest();
const sha256 = (...parts: Buffer[]) => createHash("sha256").update(Buffer.concat(parts)).digest();

export const knownKey = () => new AuthKey(KEY, KEY_HASH);

type Answer = { getBytes(): Buffer } | undefined;

interface Link {
    sessionId: Buffer;
    receive(packet: Buffer): void;
    end(error: Error): void;
}

function crypt(data: Buffer, msgKey: Buffer, from: 0 | 8): Buffer {
    const a = sha256(msgKey, KEY.subarray(from, from + 36));
    const b = sha256(KEY.subarray(from + 40, from + 76), msgKey);
    const aes = new IGE(
        Buffer.concat([a.subarray(0, 8), b.subarray(8, 24), a.subarray(24)]),
        Buffer.concat([b.subarray(0, 8), a.subarray(8, 24), b.subarray(24)])
    );
    const result = Buffer.from(from ? aes.encryptIge(data) : aes.decryptIge(data));
    aes.dispose();
    return result;
}

export function container(messages: { msgId: bigInt.BigInteger; seqNo?: number; body: Buffer }[]): Buffer {
    const writer = new Writer();
    writer.uint(MessageContainer.CONSTRUCTOR_ID);
    writer.int(messages.length);
    for (const { msgId, seqNo = 1, body } of messages) {
        writer.long(msgId);
        writer.int(seqNo);
        writer.int(body.length);
        writer.raw(body);
    }
    return writer.finish();
}

export function rpcResult(reqMsgId: bigInt.BigInteger, body: Buffer): Buffer {
    const writer = new Writer();
    writer.uint(RPCResult.CONSTRUCTOR_ID);
    writer.long(reqMsgId);
    writer.raw(body);
    return writer.finish();
}

function serviceAnswer(request: unknown, msgId: bigInt.BigInteger): Answer {
    if (request instanceof Api.PingDelayDisconnect) return new Api.Pong({ msgId, pingId: request.pingId });
    if (request instanceof Api.MsgsStateReq) return new Api.MsgsStateInfo({ reqMsgId: msgId, info: Buffer.alloc(request.msgIds.length, 1) });
    return undefined;
}

export class FakeServer {
    readonly requests: { name: string; msgId: bigInt.BigInteger; request: any; hasHeader: boolean; after?: string; salt: string }[] = [];
    readonly dialed: string[] = [];
    answer: (request: any, msgId: bigInt.BigInteger) => Answer | Promise<Answer> = () => undefined;
    accept: (address: string) => void | Promise<void> = () => {};
    delayMs = 0;
    futureSalts?: () => Api.FutureSalt[];
    refusal?: Error | Buffer;
    private lastId = 0n;
    private link?: Link;

    names() {
        return this.requests.map(({ name }) => name);
    }

    connection(ip = "10.0.0.1", port = 443): Connection {
        const packets: Buffer[] = [];
        let waiting: { resolve(packet: Buffer): void; reject(error: Error): void } | undefined;
        let ended: Error | undefined;
        const link: Link = {
            sessionId: Buffer.alloc(8),
            receive: (packet) => (waiting ? (waiting.resolve(packet), (waiting = undefined)) : void packets.push(packet)),
            end: (error) => {
                ended ??= error;
                waiting?.reject(error);
            },
        };
        return {
            ip,
            port,
            socket: {},
            usesRandomPadding: false,
            connect: async () => {
                this.dialed.push(`${ip}:${port}`);
                await this.accept(`${ip}:${port}`);
                this.link = link;
            },
            send: async (packet: Buffer) => {
                if (this.refusal instanceof Error) link.end(this.refusal);
                else if (this.refusal) link.receive(this.refusal);
                else this.read(link, packet);
            },
            recv: () =>
                new Promise<Buffer>((resolve, reject) => {
                    if (ended) return reject(ended);
                    if (packets.length) return resolve(packets.shift()!);
                    waiting = { resolve, reject };
                }),
            disconnect: async () => link.end(new Error("closed")),
            clone: () => this.connection(ip, port),
            toString: () => `${ip}:${port}`,
        } as unknown as Connection;
    }

    drop(error: Error = new Error("dropped")) {
        this.link?.end(error);
    }

    nextId(): bigInt.BigInteger {
        const now = (BigInt(Math.floor(Date.now() / 1000)) << 32n) | 1n;
        this.lastId = now > this.lastId ? now : this.lastId + 4n;
        return bigInt(this.lastId);
    }

    push(body: Buffer, msgId = this.nextId(), seqNo = 1, link = this.link) {
        if (!link) return;
        const head = Buffer.alloc(32);
        link.sessionId.copy(head, 8);
        head.writeBigInt64LE(BigInt(msgId.toString()), 16);
        head.writeInt32LE(seqNo, 24);
        head.writeInt32LE(body.length, 28);
        const padding = Buffer.alloc(12 + ((16 - ((44 + body.length) % 16)) % 16));
        const plain = Buffer.concat([head, body, padding]);
        const msgKey = sha256(KEY.subarray(96, 128), plain).subarray(8, 24);
        link.receive(Buffer.concat([KEY_HASH.subarray(12, 20), msgKey, crypt(plain, msgKey, 8)]));
    }

    private saltsFor(request: unknown, reqMsgId: bigInt.BigInteger): Answer {
        const isWanted = this.futureSalts && request instanceof Api.GetFutureSalts;
        return isWanted ? new Api.FutureSalts({ reqMsgId, now: Math.floor(Date.now() / 1000), salts: this.futureSalts!() }) : undefined;
    }

    private read(link: Link, packet: Buffer) {
        const plain = crypt(Buffer.from(packet.subarray(24)), packet.subarray(8, 24), 0);
        link.sessionId = Buffer.from(plain.subarray(8, 16));
        const reader = new Reader(plain.subarray(16));
        const msgId = reader.readLong();
        const seqNo = reader.readInt();
        const length = reader.readInt();
        this.handle(link, new TLMessage(msgId, seqNo, new Reader(plain.subarray(32, 32 + length)).tgReadObject()), String(plain.readBigInt64LE(0)));
    }

    private handle(link: Link, { msgId, seqNo, obj }: TLMessage, salt: string): void {
        if (obj instanceof MessageContainer) return obj.messages.forEach((message) => this.handle(link, message, salt));
        if (obj instanceof GZIPPacked) return this.handle(link, new TLMessage(msgId, seqNo, new Reader(obj.data).tgReadObject()), salt);
        const chain = obj instanceof Api.InvokeAfterMsg ? obj : undefined;
        let request = (chain?.query ?? obj) as any;
        const hasHeader = request instanceof Api.InvokeWithLayer;
        while (request.query) request = request.query;
        this.requests.push({ name: request.className, msgId, request, hasHeader, after: chain?.msgId.toString(), salt });
        void Promise.resolve(this.answer(request, msgId)).then((answer) => {
            const body = answer ? rpcResult(msgId, answer.getBytes()) : (this.saltsFor(request, msgId) ?? serviceAnswer(request, msgId))?.getBytes();
            if (!body) return;
            const send = () => this.push(body, this.nextId(), 1, link);
            if (this.delayMs) setTimeout(send, this.delayMs);
            else send();
        });
    }
}

export function clientOf(server: FakeServer, options: TelegramClientParams = {}, session = new MemorySession()): TelegramClient {
    session.setDC(2, "10.0.0.1", 8443);
    session.setAuthKey(knownKey(), 2);
    const client = new TelegramClient(session, 1, "hash", options);
    vi.spyOn(client, "_createConnection").mockImplementation(({ ipAddress, port }) => server.connection(ipAddress, port));
    return client;
}

export function config(dcOptions: { id: number; ip: string; cdn?: boolean; mediaOnly?: boolean }[] = []): Api.Config {
    const fields = { date: 1, expires: 3601, thisDc: 2, dcTxtDomainName: "", chatSizeMax: 1, megagroupSizeMax: 1, forwardedCountMax: 1 };
    const limits = { editTimeLimit: 1, revokeTimeLimit: 1, revokePmTimeLimit: 1, ratingEDecay: 1, stickersRecentLimit: 1, channelsReadMediaPeriod: 1 };
    const times = { onlineUpdatePeriodMs: 1, offlineBlurTimeoutMs: 1, offlineIdleTimeoutMs: 1, onlineCloudTimeoutMs: 1, notifyCloudDelayMs: 1, notifyDefaultDelayMs: 1 };
    const calls = { pushChatPeriodMs: 1, pushChatLimit: 1, callReceiveTimeoutMs: 1, callRingTimeoutMs: 1, callConnectTimeoutMs: 1, callPacketTimeoutMs: 1 };
    const rest = { meUrlPrefix: "", captionLengthMax: 1, messageLengthMax: 1, webfileDcId: 2, testMode: false };
    const options = dcOptions.map(({ id, ip, cdn, mediaOnly }) => new Api.DcOption({ id, ipAddress: ip, port: 443, cdn, mediaOnly }));
    return new Api.Config({ ...fields, ...limits, ...times, ...calls, ...rest, dcOptions: options });
}
