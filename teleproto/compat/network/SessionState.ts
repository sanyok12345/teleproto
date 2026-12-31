import bigInt from "big-integer";
import { AuthKey } from "../../crypto/AuthKey";
import { InvalidBufferError, SecurityError } from "../../errors";
import type { Logger } from "../../extensions/Logger";
import { ServerClock } from "../../network/mtproto/clock/ServerClock";
import { timeOf } from "../../network/mtproto/clock/MessageIds";
import { PACKET_HEAD } from "../../network/mtproto/packet/PacketCipher";
import { WorkingKey, type KeyHome } from "../../network/session/keys/WorkingKey";
import { invokeAfter } from "../../network/session/requests/requestParts";
import { SessionState as CurrentState } from "../../network/session/SessionState";
import { Buffer } from "../../platform";
import { toNativeBigInt } from "../../platform/bigInt";
import { Reader } from "../../tl/binary/Reader";
import type { Writer } from "../../tl/binary/Writer";
import { GZIPPacked, TLMessage, readBody } from "../../tl/core";

export { InvalidAuthKeyError } from "../../network/mtproto/packet/PacketCipher";

export class DuplicateMessageError extends SecurityError {
    constructor(readonly msgId: bigInt.BigInteger) {
        super(`Duplicate message ${msgId}`);
    }
}

/** The numbers and the key of a session, for programs that write and read messages themselves. */
export class SessionState {
    private readonly current: CurrentState;
    private readonly ownKey: WorkingKey;

    constructor(authKey: AuthKey | undefined, private readonly log: Logger, securityChecks = true, current?: CurrentState, home?: KeyHome) {
        this.current = current ?? new CurrentState(new ServerClock(), securityChecks);
        this.ownKey = new WorkingKey(home ?? { authKey: authKey ?? new AuthKey(), authorized: true, salts: [] });
    }

    get sessionId(): bigInt.BigInteger {
        return bigInt(this.current.id);
    }

    get salt(): bigInt.BigInteger {
        const { home, salts } = this.key;
        return home.salts.length ? bigInt(salts.current(this.current.clock.at(performance.now()))) : bigInt.zero;
    }

    set salt(salt: bigInt.BigInteger) {
        this.key.salts.replace(toNativeBigInt(salt), this.current.clock.at(performance.now()));
    }

    get timeOffset(): number {
        return this.current.clock.at(performance.now()) - Date.now() / 1000;
    }

    set timeOffset(offset: number) {
        this.current.clock.correct(Date.now() / 1000 + offset, performance.now());
    }

    hasReceived(msgId: bigInt.BigInteger): boolean {
        return this.current.check.packets.has(toNativeBigInt(msgId));
    }

    reset() {
        this.current.reset();
    }

    newMsgId(): bigInt.BigInteger {
        return bigInt(this.current.ids.next(performance.now()));
    }

    nextSeqNo(contentRelated: boolean): number {
        return this.current.ids.sequence(contentRelated);
    }

    updateTimeOffset(correctMsgId: bigInt.BigInteger): number {
        this.current.clock.correct(timeOf(toNativeBigInt(correctMsgId)), performance.now());
        this.current.ids.followClock();
        this.log.debug(`Updated time offset to ${this.timeOffset.toFixed(3)}s`);
        return this.timeOffset;
    }

    async writeDataAsMessage(writer: Writer, data: Buffer, contentRelated: boolean, afterId?: bigInt.BigInteger, forcedMsgId?: bigInt.BigInteger, compress = contentRelated): Promise<bigInt.BigInteger> {
        const msgId = forcedMsgId ?? this.newMsgId();
        const linked = afterId ? Buffer.concat([invokeAfter([toNativeBigInt(afterId)]), data]) : data;
        const body = GZIPPacked.gzipIfSmaller(compress, linked);
        writer.long(msgId);
        writer.int(this.nextSeqNo(contentRelated));
        writer.int(body.length);
        writer.raw(body);
        return msgId;
    }

    async encryptMessageData(data: Buffer, randomPadding = false): Promise<Buffer> {
        const { cipher } = await this.readyKey();
        const packet = cipher.allocate(data.length, randomPadding);
        data.copy(packet, PACKET_HEAD);
        return cipher.seal(packet, data.length, { salt: toNativeBigInt(this.salt), sessionId: this.current.id });
    }

    async decryptMessageData(body: Buffer): Promise<TLMessage> {
        if (body.length < 8) throw new InvalidBufferError(body);
        const packet = (await this.readyKey()).cipher.open(body);
        const msgId = bigInt(packet.msgId);
        if (!this.current.check.accept(packet, this.current.id, performance.now())) throw new DuplicateMessageError(msgId);
        return new TLMessage(msgId, packet.seqNo, readBody(new Reader(packet.body), packet.body.length));
    }

    toJSON() {
        const { sessionId, salt, timeOffset } = this;
        return { sessionId, salt, timeOffset };
    }

    private get key(): WorkingKey {
        return this.current.key ?? this.ownKey;
    }

    private async readyKey(): Promise<WorkingKey> {
        await this.key.home.authKey.waitForKey();
        return this.key;
    }
}
