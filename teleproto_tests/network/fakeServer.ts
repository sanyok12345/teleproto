import { createHash } from "node:crypto";
import { vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import type { TelegramClientParams } from "../../teleproto/client/TelegramBaseClient";
import { AuthKey } from "../../teleproto/crypto/AuthKey";
import { IGE } from "../../teleproto/crypto/IGE";
import { InvalidBufferError } from "../../teleproto/errors";
import type { Connection } from "../../teleproto/network/connection";
import { MemorySession } from "../../teleproto/sessions";
import { GZIPPacked, MessageContainer, RPCResult, TLMessage } from "../../teleproto/tl/core";
import { Reader } from "../../teleproto/tl/binary/Reader";
import { Writer } from "../../teleproto/tl/binary/Writer";
import type { KeyServer } from "./keyServer";

const KEY = Buffer.alloc(256, 42);
const PQ = Buffer.from("17ed48941a08f981", "hex");
const CHECK_ID = 1n;
const HOUR_S = 3600;

const hash = (kind: "sha1" | "sha256", ...parts: Buffer[]) => createHash(kind).update(Buffer.concat(parts)).digest();
const idOf = (key: Buffer) => hash("sha1", key).toString("hex", 12, 20);

export const knownKey = () => new AuthKey(KEY, hash("sha1", KEY));

/** How the server says yes. */
export const yes = { getBytes: () => Buffer.from("b5757299", "hex") };

/** The error with which a connection ends after the server has sent this code instead of a packet. */
export function transportError(code: number): InvalidBufferError {
    const body = Buffer.alloc(4);
    body.writeInt32LE(code);
    return new InvalidBufferError(body);
}

type Answer = { getBytes(): Buffer } | undefined;

export interface SeenRequest {
    name: string;
    request: any;
    msgId: bigInt.BigInteger;
    seqNo: number;
    container?: bigInt.BigInteger;
    hasHeader: boolean;
    isCompressed: boolean;
    after?: string;
    session: string;
    keyId: string;
    salt: bigint;
}

interface Link {
    keyId: string;
    salt: bigint;
    sessionId: Buffer;
    receive(packet: Buffer): void;
    end(error: Error): void;
}

function crypt(key: Buffer, data: Buffer, msgKey: Buffer, from: 0 | 8): Buffer {
    const a = hash("sha256", msgKey, key.subarray(from, from + 36));
    const b = hash("sha256", key.subarray(from + 40, from + 76), msgKey);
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

export const futureSalt = (salt: number, validSince: number, validUntil: number) => new Api.FutureSalt({ salt: bigInt(salt), validSince, validUntil });

function saltsForThreeHours(): Api.FutureSalt[] {
    const now = Math.floor(Date.now() / 1000);
    return [0, 1, 2].map((hour) => futureSalt(hour, now + hour * HOUR_S - 60, now + (hour + 2) * HOUR_S));
}

function resPq(packet: Buffer): Buffer {
    const { nonce } = new Reader(packet.subarray(20)).tgReadObject() as unknown as Api.ReqPqMulti;
    const answer = new Api.ResPQ({ nonce, serverNonce: bigInt(1), pq: PQ, serverPublicKeyFingerprints: [] }).getBytes();
    const head = Buffer.alloc(20);
    head.writeInt32LE(1, 8);
    head.writeInt32LE(answer.length, 16);
    return Buffer.concat([head, answer]);
}

export async function answered<T>(promise: Promise<T>): Promise<T> {
    promise.catch(() => {});
    await vi.advanceTimersByTimeAsync(5);
    return promise;
}

let servers = 0;

/** The servers of all data centers in memory. They understand the encrypted protocol and note what they have seen. */
export class FakeServer {
    readonly requests: SeenRequest[] = [];
    /** The names of the messages in each packet. */
    readonly packets: string[][] = [];
    readonly salts: bigint[] = [];
    readonly dialed: string[] = [];
    /** Where connections were checked, once for every question. */
    readonly checked: string[] = [];
    /** The keys the server knows. */
    readonly keys = new Map<string, Buffer>([[idOf(KEY), KEY]]);
    /** Makes keys with the client, if it is there. */
    keyServer?: KeyServer;
    answer: (request: any, msgId: bigInt.BigInteger) => Answer | Promise<Answer> = () => undefined;
    accept: (address: string) => void | Promise<void> = () => {};
    offeredSalts: () => Api.FutureSalt[] = saltsForThreeHours;
    delayMs = 0;
    isSilent = false;
    /** What every encrypted packet gets instead of an answer. */
    refusal?: Error | Buffer;
    /** How many connections are open. */
    open = 0;
    private readonly firstId = BigInt((servers++ % 1000) * 2 ** 20 + 1);
    private lastId = 0n;
    private link?: Link;
    private readonly links: Link[] = [];
    private readonly delayed = new Set<ReturnType<typeof setTimeout>>();

    names() {
        return this.requests.map(({ name }) => name);
    }

    seen(name: string): SeenRequest[] {
        return this.requests.filter((request) => request.name === name);
    }

    forgetWhatWasSeen() {
        for (const list of [this.requests, this.packets, this.salts, this.dialed, this.checked]) list.length = 0;
    }

    connection(ip = "10.0.0.1", port = 443): Connection {
        const packets: Buffer[] = [];
        let waiting: { resolve(packet: Buffer): void; reject(error: Error): void } | undefined;
        let ended: Error | undefined;
        let isOpen = false;
        const link: Link = {
            keyId: idOf(KEY),
            salt: 0n,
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
                this.open++;
                isOpen = true;
                await this.accept(`${ip}:${port}`);
                if (!isOpen) return;
                this.link = link;
                this.links.push(link);
            },
            send: async (packet: Buffer) => {
                if (!isOpen) throw new Error("Not connected");
                if (packet.readBigInt64LE(0) === 0n) void this.answerPlain(link, packet, `${ip}:${port}`);
                else if (this.refusal instanceof Error) link.end(this.refusal);
                else if (this.refusal) link.receive(this.refusal);
                else this.read(link, packet);
            },
            recv: () =>
                new Promise<Buffer>((resolve, reject) => {
                    if (ended) return reject(ended);
                    if (packets.length) return resolve(packets.shift()!);
                    waiting = { resolve, reject };
                }),
            disconnect: async () => {
                if (isOpen) this.open--;
                isOpen = false;
                link.end(new Error("closed"));
            },
            isConnected: () => isOpen && !ended,
            clone: () => this.connection(ip, port),
            toString: () => `${ip}:${port}`,
        } as unknown as Connection;
    }

    /** Ends the connection that was used last. */
    drop(error: Error = new Error("dropped")) {
        this.link?.end(error);
    }

    /** Forgets the answers that are still under way. */
    stop() {
        for (const timer of this.delayed) clearTimeout(timer);
        this.delayed.clear();
    }

    nextId(): bigInt.BigInteger {
        const now = (BigInt(Math.floor(Date.now() / 1000)) << 32n) | this.firstId;
        this.lastId = now > this.lastId ? now : this.lastId + 4n;
        return bigInt(this.lastId);
    }

    /** Sends a message that asks for no acknowledgement. */
    tell(message: { getBytes(): Buffer }) {
        this.push(message.getBytes(), this.nextId(), 0);
    }

    push(body: Buffer, msgId = this.nextId(), seqNo = 1, link = this.link) {
        const key = link && this.keys.get(link.keyId);
        if (!key) return;
        const head = Buffer.alloc(32);
        link.sessionId.copy(head, 8);
        head.writeBigInt64LE(BigInt(msgId.toString()), 16);
        head.writeInt32LE(seqNo, 24);
        head.writeInt32LE(body.length, 28);
        const padding = Buffer.alloc(12 + ((16 - ((44 + body.length) % 16)) % 16));
        const plain = Buffer.concat([head, body, padding]);
        const msgKey = hash("sha256", key.subarray(96, 128), plain).subarray(8, 24);
        link.receive(Buffer.concat([Buffer.from(link.keyId, "hex"), msgKey, crypt(key, plain, msgKey, 8)]));
    }

    private async answerPlain(link: Link, packet: Buffer, address: string) {
        const isCheck = packet.readBigInt64LE(8) === CHECK_ID;
        if (isCheck) this.checked.push(address);
        if (this.isSilent) return;
        const answer = isCheck || !this.keyServer ? resPq(packet) : await this.keyServer.receive(packet);
        for (const key of this.keyServer?.keys ?? []) this.keys.set(idOf(key), key);
        if (answer) this.later(() => link.receive(answer));
    }

    private later(send: () => void) {
        if (!this.delayMs) return send();
        const timer = setTimeout(() => {
            this.delayed.delete(timer);
            send();
        }, this.delayMs);
        this.delayed.add(timer);
    }

    private read(link: Link, packet: Buffer) {
        this.link = link;
        link.keyId = packet.toString("hex", 0, 8);
        const key = this.keys.get(link.keyId);
        if (!key) return link.end(transportError(-404));
        const plain = crypt(key, Buffer.from(packet.subarray(24)), packet.subarray(8, 24), 0);
        link.salt = plain.readBigInt64LE(0);
        link.sessionId = Buffer.from(plain.subarray(8, 16));
        this.salts.push(link.salt);
        const reader = new Reader(plain.subarray(16));
        const msgId = reader.readLong();
        const seqNo = reader.readInt();
        const length = reader.readInt();
        const before = this.requests.length;
        this.handle(link, new TLMessage(msgId, seqNo, new Reader(plain.subarray(32, 32 + length)).tgReadObject()));
        this.packets.push(this.names().slice(before));
    }

    private handle(link: Link, { msgId, seqNo, obj }: TLMessage, inside?: bigInt.BigInteger): void {
        if (obj instanceof MessageContainer) return obj.messages.forEach((message) => this.handle(link, message, msgId));
        const wrappers: any[] = [];
        let request = obj as any;
        while (request instanceof GZIPPacked || typeof request.query === "object") {
            wrappers.push(request);
            request = request instanceof GZIPPacked ? new Reader(request.data).tgReadObject() : request.query;
        }
        const order = wrappers.find((wrapper) => wrapper instanceof Api.InvokeAfterMsg || wrapper instanceof Api.InvokeAfterMsgs);
        this.requests.push({
            name: request.className,
            request,
            msgId,
            seqNo,
            container: inside,
            hasHeader: wrappers[0] instanceof Api.InvokeWithLayer,
            isCompressed: wrappers.some((wrapper) => wrapper instanceof GZIPPacked),
            after: order && ("msgIds" in order ? order.msgIds : [order.msgId]).join(),
            session: link.sessionId.toString("hex"),
            keyId: link.keyId,
            salt: link.salt,
        });
        if (this.isSilent) return;
        void Promise.resolve(this.answer(request, msgId)).then((answer) => {
            const isAboutKeys = request instanceof Api.auth.BindTempAuthKey || request instanceof Api.auth.DropTempAuthKeys;
            const result = answer ?? (isAboutKeys ? yes : undefined);
            const body = result ? rpcResult(msgId, result.getBytes()) : this.serviceAnswer(request, msgId)?.getBytes();
            if (body) this.later(() => this.push(body, this.nextId(), result ? 1 : 0, link));
        });
    }

    private serviceAnswer(request: unknown, msgId: bigInt.BigInteger): Answer {
        if (request instanceof Api.GetFutureSalts) return new Api.FutureSalts({ reqMsgId: msgId, now: Math.floor(Date.now() / 1000), salts: this.offeredSalts() });
        if (request instanceof Api.PingDelayDisconnect) return new Api.Pong({ msgId, pingId: request.pingId });
        if (request instanceof Api.MsgsStateReq) return new Api.MsgsStateInfo({ reqMsgId: msgId, info: Buffer.alloc(request.msgIds.length, 1) });
        return request instanceof Api.DestroyAuthKey ? new Api.DestroyAuthKeyOk() : undefined;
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
