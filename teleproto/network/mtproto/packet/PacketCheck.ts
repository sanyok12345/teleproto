import { secondOf, type MsgId } from "../clock/MessageIds";
import { ReceivedIds } from "../clock/ReceivedIds";
import type { ServerClock } from "../clock/ServerClock";
import { LinkFault } from "../LinkFault";
import type { OpenedPacket } from "./PacketCipher";

const MAX_AGE_S = 300;

export class PacketCheck {
    readonly packets = new ReceivedIds();
    private readonly updates = new ReceivedIds();

    constructor(
        private readonly clock: ServerClock,
        private readonly isStrict: boolean
    ) {}

    accept({ sessionId, msgId }: OpenedPacket, ownSessionId: bigint, now: number): boolean {
        if (this.isStrict && sessionId !== ownSessionId) throw new LinkFault("Server replied with a wrong session ID");
        if (this.isStrict && !(msgId & 1n)) throw new LinkFault(`Server sent an even msg_id ${msgId}`);
        const registration = this.packets.register(msgId);
        if (this.isStrict && registration === "forgotten") throw tooOld(msgId);
        if (this.isStrict && registration === "repeated") return false;
        const sentAt = secondOf(msgId);
        this.clock.observe(sentAt, now);
        if (this.isStrict && this.clock.at(now) - sentAt > MAX_AGE_S) throw new LinkFault(`Message ${msgId} is too old`);
        return true;
    }

    acceptUpdate(msgId: MsgId): boolean {
        const registration = this.updates.register(msgId);
        if (registration === "forgotten") throw tooOld(msgId);
        return registration === "new";
    }

    reset() {
        this.packets.clear();
        this.updates.clear();
    }
}

function tooOld(msgId: MsgId): LinkFault {
    return new LinkFault(`Message ${msgId} is older than all the known ones`, { endsSession: true, sparesAddress: true });
}
