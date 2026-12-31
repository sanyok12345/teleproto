import type { Buffer } from "../../../platform";
import { MessageContainer } from "../../../tl/core";
import type { MessageIds, MsgId } from "../clock/MessageIds";
import { PACKET_HEAD, type PacketCipher, type PacketHead } from "./PacketCipher";

const MESSAGE_HEAD = 16;
const CONTAINER_HEAD = 8;

interface Message {
    readonly msgId: MsgId;
    readonly seqNo: number;
    readonly length: number;
    readonly parts: readonly Buffer[];
}

export interface MessageOptions {
    readonly isContent?: boolean;
    readonly msgId?: MsgId;
}

export interface Envelope {
    containerId?: MsgId;
    hasArrived?: boolean;
}

function writeHead(packet: Buffer, at: number, { msgId, seqNo, length }: Omit<Message, "parts">): number {
    packet.writeBigInt64LE(msgId, at);
    packet.writeInt32LE(seqNo, at + 8);
    packet.writeInt32LE(length, at + 12);
    return at + MESSAGE_HEAD;
}

export class PacketBuilder {
    readonly envelope: Envelope = {};
    private readonly messages: Message[] = [];
    private size = 0;

    constructor(
        private readonly ids: MessageIds,
        private readonly now: number
    ) {}

    get count(): number {
        return this.messages.length;
    }

    add(parts: readonly Buffer[], { isContent = false, msgId = this.ids.next(this.now) }: MessageOptions = {}): MsgId {
        const length = parts.reduce((sum, part) => sum + part.length, 0);
        this.messages.push({ msgId, seqNo: this.ids.sequence(isContent), length, parts });
        this.size += MESSAGE_HEAD + length;
        return msgId;
    }

    build(cipher: PacketCipher, head: PacketHead, hasRandomPadding: boolean): Buffer {
        const isContainer = this.count > 1;
        const length = this.size + (isContainer ? MESSAGE_HEAD + CONTAINER_HEAD : 0);
        const packet = cipher.allocate(length, hasRandomPadding);
        let at = isContainer ? this.writeContainerHead(packet, PACKET_HEAD) : PACKET_HEAD;
        for (const message of this.messages) {
            at = writeHead(packet, at, message);
            for (const part of message.parts) at += part.copy(packet, at);
        }
        return cipher.seal(packet, length, head);
    }

    private writeContainerHead(packet: Buffer, at: number): number {
        const msgId = (this.envelope.containerId = this.ids.next(this.now));
        const from = writeHead(packet, at, { msgId, seqNo: this.ids.sequence(false), length: CONTAINER_HEAD + this.size });
        packet.writeUInt32LE(MessageContainer.CONSTRUCTOR_ID, from);
        packet.writeInt32LE(this.count, from + 4);
        return from + CONTAINER_HEAD;
    }
}
