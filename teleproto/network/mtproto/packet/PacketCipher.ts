import type { AuthKey } from "../../../crypto/AuthKey";
import { IGE } from "../../../crypto/IGE";
import { InvalidBufferError, SecurityError } from "../../../errors";
import { toSignedLittleBuffer } from "../../../Helpers";
import { Buffer, crypto } from "../../../platform";
import type { MsgId } from "../clock/MessageIds";

export const PACKET_HEAD = 40;
const ENCRYPTED_FROM = 24;
const PLAIN_HEAD = 32;
const BLOCK = 16;
const MIN_PADDING = 12;
const MAX_PADDING = 1024;
const PADDED_SIZES = [64, 128, 192, 256, 384, 512, 768, 1024, 1280];
const PADDED_STEP = 448;
const JOINED_HASH_LIMIT = 16 * 1024;

const TO_SERVER = 0;
const FROM_SERVER = 8;
const keyInput = Buffer.allocUnsafe(52);

export interface PacketHead {
    readonly salt: bigint;
    readonly sessionId: bigint;
}

export interface OpenedPacket {
    readonly sessionId: bigint;
    readonly msgId: MsgId;
    readonly seqNo: number;
    readonly body: Buffer;
}

export class InvalidAuthKeyError extends SecurityError {
    constructor() {
        super("Server replied with an invalid auth key");
    }
}

function paddedSize(size: number, isRandom: boolean): number {
    if (isRandom) return (size + crypto.randomInt(256) + MIN_PADDING + BLOCK - 1) & -BLOCK;
    const minimal = (size + MIN_PADDING + BLOCK - 1) & -BLOCK;
    const largest = PADDED_SIZES[PADDED_SIZES.length - 1];
    return PADDED_SIZES.find((value) => minimal <= value) ?? Math.ceil((minimal - largest) / PADDED_STEP) * PADDED_STEP + largest;
}

function messageKey(key: Buffer, plain: Buffer, direction: number): Buffer {
    const secret = key.subarray(88 + direction, 120 + direction);
    const isLong = plain.length > JOINED_HASH_LIMIT;
    const hash = isLong ? crypto.createHash("sha256").update(secret).update(plain).digest() : crypto.hash("sha256", Buffer.concat([secret, plain]));
    return hash.subarray(8, 24);
}

function aesOf(key: Buffer, msgKey: Buffer, direction: number): IGE {
    msgKey.copy(keyInput, 0);
    key.copy(keyInput, 16, direction, direction + 36);
    const a = crypto.hash("sha256", keyInput);
    key.copy(keyInput, 0, direction + 40, direction + 76);
    msgKey.copy(keyInput, 36);
    const b = crypto.hash("sha256", keyInput);
    const aesKey = Buffer.concat([a.subarray(0, 8), b.subarray(8, 24), a.subarray(24, 32)]);
    return new IGE(aesKey, Buffer.concat([b.subarray(0, 8), a.subarray(8, 24), b.subarray(24, 32)]));
}

export class PacketCipher {
    private keyId?: AuthKey["keyId"];
    private keyIdBytes: Buffer = Buffer.alloc(0);

    constructor(private readonly authKey: AuthKey) {}

    allocate(length: number, hasRandomPadding: boolean): Buffer {
        return Buffer.allocUnsafe(ENCRYPTED_FROM + paddedSize(PACKET_HEAD - ENCRYPTED_FROM + length, hasRandomPadding));
    }

    seal(packet: Buffer, length: number, { salt, sessionId }: PacketHead): Buffer {
        const key = this.key();
        const end = PACKET_HEAD + length;
        packet.writeBigInt64LE(BigInt.asIntN(64, salt), 24);
        packet.writeBigInt64LE(BigInt.asIntN(64, sessionId), 32);
        crypto.randomFill(packet, end, packet.length - end);
        const plain = packet.subarray(ENCRYPTED_FROM);
        const msgKey = messageKey(key, plain, TO_SERVER);
        this.keyIdBytes.copy(packet, 0);
        msgKey.copy(packet, 8);
        const aes = aesOf(key, msgKey, TO_SERVER);
        aes.encryptIge(plain, plain);
        aes.dispose();
        return packet;
    }

    open(packet: Buffer): OpenedPacket {
        if (packet.length < 8) throw new InvalidBufferError(packet);
        const key = this.key();
        if (this.keyIdBytes.compare(packet, 0, 8) !== 0) throw new InvalidAuthKeyError();
        const end = packet.length - ((packet.length - ENCRYPTED_FROM) % BLOCK);
        if (end < ENCRYPTED_FROM + PLAIN_HEAD + BLOCK) throw new SecurityError("Invalid encrypted payload length");
        const msgKey = packet.subarray(8, ENCRYPTED_FROM);
        const plain = packet.subarray(ENCRYPTED_FROM, end);
        const aes = aesOf(key, msgKey, FROM_SERVER);
        aes.decryptIge(plain, plain);
        aes.dispose();
        if (!msgKey.equals(messageKey(key, plain, FROM_SERVER))) throw new SecurityError("Received msg_key doesn't match with expected one");
        const length = plain.readInt32LE(PLAIN_HEAD - 4);
        const padding = packet.length - ENCRYPTED_FROM - PLAIN_HEAD - length;
        if (length < 0 || length % 4 || padding < MIN_PADDING || padding > MAX_PADDING) throw new SecurityError("Invalid message length");
        return {
            sessionId: plain.readBigInt64LE(8),
            msgId: plain.readBigInt64LE(16),
            seqNo: plain.readInt32LE(24),
            body: plain.subarray(PLAIN_HEAD, PLAIN_HEAD + length),
        };
    }

    private key(): Buffer {
        const key = this.authKey.getKey();
        const { keyId } = this.authKey;
        if (!key || !keyId) throw new Error("Auth key unset");
        if (keyId !== this.keyId) {
            this.keyId = keyId;
            this.keyIdBytes = toSignedLittleBuffer(keyId, 8);
        }
        return key;
    }
}
