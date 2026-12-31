import { toNativeBigInt } from "../../platform/bigInt";
import bigInt = require("big-integer");
import type { AuthKey } from "../../crypto/AuthKey";
import {
    generateRandomLong,
    readBufferFromBigInt,
    toSignedLittleBuffer,
} from "../../Helpers";
import { Buffer, crypto } from "../../platform";
import { Api } from "../../tl";
import { GZIPPacked, TLMessage, readBody } from "../../tl/core";
import { Reader } from "../../tl/binary/Reader";
import type { Writer } from "../../tl/binary/Writer";
import type { Logger } from "../../extensions/Logger";
import { IGE } from "../../crypto/IGE";
import { InvalidBufferError, SecurityError } from "../../errors";
import { ReceivedIdsManager } from "./ReceivedIds";
import { ServerClock } from "./ServerClock";

export class DuplicateMessageError extends SecurityError {
    constructor(readonly msgId: bigInt.BigInteger) {
        super(`Duplicate message ${msgId}`);
    }
}

export class InvalidAuthKeyError extends SecurityError {
    constructor() {
        super("Server replied with an invalid auth key");
    }
}

const PADDED_SIZES = [64, 128, 192, 256, 384, 512, 768, 1024, 1280];
const MAX_MESSAGE_AGE_S = 300;
const MAX_MESSAGE_LEAD_S = 30;
const JOINED_HASH_LIMIT = 16 * 1024;

const hashInput = Buffer.allocUnsafe(52);

function sha256(prefix: Buffer, data: Buffer): Buffer {
    if (data.length > JOINED_HASH_LIMIT) return crypto.createHash("sha256").update(prefix).update(data).digest();
    return crypto.hash("sha256", Buffer.concat([prefix, data], prefix.length + data.length));
}

function paddedSize(size: number, randomPadding: boolean): number {
    if (randomPadding) return (size + crypto.randomInt(256) + 12 + 15) & ~15;
    const minimal = (size + 12 + 15) & ~15;
    const bucket = PADDED_SIZES.find((value) => minimal <= value);
    return bucket ?? Math.ceil((minimal - 1280) / 448) * 448 + 1280;
}

function msgIdTime(msgId: bigInt.BigInteger): number {
    return Number(toNativeBigInt(msgId)) / 2 ** 32;
}

export class SessionState {
    salt = bigInt.zero;
    private id = bigInt.zero;
    private sequence = 0;
    #lastMsgId = 0n;
    private keyId?: bigInt.BigInteger;
    private readonly keyIdBytes = Buffer.alloc(8);
    private readonly receivedIds = new ReceivedIdsManager();
    private readonly updateIds = new ReceivedIdsManager();

    constructor(
        private readonly authKey: AuthKey | undefined,
        private readonly log: Logger,
        private readonly securityChecks = true,
        private readonly clock = new ServerClock()
    ) {
        this.reset();
    }

    get timeOffset(): number {
        return this.clock.offset;
    }

    set timeOffset(seconds: number) {
        this.clock.offset = seconds;
    }

    get sessionId(): bigInt.BigInteger {
        return this.id;
    }

    hasReceived(msgId: bigInt.BigInteger): boolean {
        return this.receivedIds.has(msgId);
    }

    isNewUpdate(msgId: bigInt.BigInteger): boolean {
        const isNew = this.updateIds.registerMsgId(msgId) !== "duplicate";
        this.updateIds.shrink();
        return isNew;
    }

    reset() {
        this.id = generateRandomLong(true);
        this.sequence = 0;
        this.#lastMsgId = 0n;
        this.receivedIds.clear();
        this.updateIds.clear();
    }

    private encodeKeyId(keyId: bigInt.BigInteger): Buffer {
        if (keyId !== this.keyId) {
            readBufferFromBigInt(keyId, 8).copy(this.keyIdBytes);
            this.keyId = keyId;
        }
        return this.keyIdBytes;
    }

    private calcKey(authKey: Buffer, msgKey: Buffer, client: boolean): { key: Buffer; iv: Buffer } {
        const x = client ? 0 : 8;
        msgKey.copy(hashInput, 0);
        authKey.copy(hashInput, 16, x, x + 36);
        const a = crypto.hash("sha256", hashInput);
        authKey.copy(hashInput, 0, x + 40, x + 76);
        msgKey.copy(hashInput, 36);
        const b = crypto.hash("sha256", hashInput);
        const key = Buffer.allocUnsafe(32);
        a.copy(key, 0, 0, 8);
        b.copy(key, 8, 8, 24);
        a.copy(key, 24, 24, 32);
        const iv = Buffer.allocUnsafe(32);
        b.copy(iv, 0, 0, 8);
        a.copy(iv, 8, 8, 24);
        b.copy(iv, 24, 24, 32);
        return { key, iv };
    }

    async writeDataAsMessage(
        buffer: Writer,
        data: Buffer,
        contentRelated: boolean,
        afterId?: bigInt.BigInteger,
        forcedMsgId?: bigInt.BigInteger,
        compress = contentRelated
    ): Promise<bigInt.BigInteger> {
        const msgId = forcedMsgId ?? this.newMsgId();
        const seqNo = this.nextSeqNo(contentRelated);
        const payload = afterId ? this.invokeAfter(afterId, data) : data;
        const body = await GZIPPacked.gzipIfSmaller(compress, payload);
        buffer.long(msgId);
        buffer.int(seqNo);
        buffer.int(body.length);
        buffer.raw(body);
        return msgId;
    }

    private invokeAfter(afterId: bigInt.BigInteger, data: Buffer): Buffer {
        const header = Buffer.allocUnsafe(12);
        header.writeUInt32LE(Api.InvokeAfterMsg.CONSTRUCTOR_ID, 0);
        toSignedLittleBuffer(afterId, 8).copy(header, 4);
        return Buffer.concat([header, data]);
    }

    async encryptMessageData(data: Buffer, randomPadding = false): Promise<Buffer> {
        if (!this.authKey) throw new Error("Auth key unset");
        await this.authKey.waitForKey();
        const authKey = this.authKey.getKey();
        const keyId = this.authKey.keyId;
        if (!authKey || !keyId) throw new Error("Auth key unset");

        const padLen = paddedSize(16 + data.length, randomPadding) - 16 - data.length;
        const packet = Buffer.allocUnsafe(24 + 16 + data.length + padLen);
        const plain = packet.subarray(24);
        toSignedLittleBuffer(this.salt, 8).copy(plain, 0);
        toSignedLittleBuffer(this.id, 8).copy(plain, 8);
        data.copy(plain, 16);
        crypto.randomFill(plain, 16 + data.length, padLen);

        const msgKey = sha256(authKey.subarray(88, 120), plain).subarray(8, 24);
        const { iv, key } = this.calcKey(authKey, msgKey, true);
        this.encodeKeyId(keyId).copy(packet, 0);
        msgKey.copy(packet, 8);
        const ige = new IGE(key, iv);
        ige.encryptIge(plain, plain);
        ige.dispose();
        return packet;
    }

    async decryptMessageData(body: Buffer): Promise<TLMessage> {
        if (!this.authKey) throw new Error("Auth key unset");
        if (body.length < 8) throw new InvalidBufferError(body);
        const keyId = this.authKey.keyId;
        if (!keyId || this.encodeKeyId(keyId).compare(body, 0, 8) !== 0) throw new InvalidAuthKeyError();
        const authKey = this.authKey.getKey();
        if (!authKey) throw new InvalidAuthKeyError();
        if (body.length < 24 + 32 || (body.length - 24) % 16) throw new SecurityError("Invalid encrypted payload length");

        const msgKey = body.subarray(8, 24);
        const { iv, key } = this.calcKey(authKey, msgKey, false);
        const encrypted = body.subarray(24);
        const ige = new IGE(key, iv);
        const plain = ige.decryptIge(encrypted, encrypted);
        ige.dispose();

        const ourKey = sha256(authKey.subarray(96, 128), plain);
        if (!msgKey.equals(ourKey.subarray(8, 24))) {
            throw new SecurityError("Received msg_key doesn't match with expected one");
        }

        const reader = new Reader(plain);
        reader.readLong();
        const sessionId = reader.readLong();
        if (sessionId.neq(this.id) && this.securityChecks) {
            throw new SecurityError("Server replied with a wrong session ID");
        }
        const msgId = reader.readLong();
        const seqNo = reader.readInt();
        const length = reader.readInt();
        if (this.securityChecks) {
            const padding = plain.length - 32 - length;
            if (length < 0 || length % 4 || padding < 12 || padding > 1024) throw new SecurityError("Invalid message length");
            if (msgId.isEven()) throw new SecurityError(`Server sent an even msg_id ${msgId}`);
        }
        if (sessionId.eq(this.id)) this.observeServerTime(msgId);
        const age = this.now() - msgIdTime(msgId);
        const registered = this.receivedIds.registerMsgId(msgId);
        this.receivedIds.shrink();
        if (this.securityChecks) {
            if (registered === "duplicate") throw new DuplicateMessageError(msgId);
            if (registered !== "success") throw new SecurityError(`Rejected message: ${registered}`);
            if (age > MAX_MESSAGE_AGE_S) throw new SecurityError(`Message ${msgId} is too old`);
            if (age < -MAX_MESSAGE_LEAD_S) throw new SecurityError(`Message ${msgId} is too far in the future`);
        }
        return new TLMessage(msgId, seqNo, readBody(reader, length));
    }

    private now(): number {
        return this.clock.now();
    }

    private observeServerTime(msgId: bigInt.BigInteger) {
        this.clock.observe(msgIdTime(msgId));
    }

    newMsgId(): bigInt.BigInteger {
        const candidate = BigInt(Math.floor(this.now() * 2 ** 32)) & ~3n;
        this.#lastMsgId = candidate > this.#lastMsgId ? candidate : this.#lastMsgId + 4n;
        return bigInt(this.#lastMsgId);
    }

    updateTimeOffset(correctMsgId: bigInt.BigInteger): number {
        const old = this.timeOffset;
        this.timeOffset = msgIdTime(correctMsgId) - Date.now() / 1000;
        this.#lastMsgId = 0n;
        this.log.debug(`Updated time offset from ${old.toFixed(3)}s to ${this.timeOffset.toFixed(3)}s`);
        return this.timeOffset;
    }

    nextSeqNo(contentRelated: boolean): number {
        if (!contentRelated) return this.sequence * 2;
        return this.sequence++ * 2 + 1;
    }
}
