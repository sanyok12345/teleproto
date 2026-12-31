import { generateRandomLong } from "../../Helpers";
import { toNativeBigInt } from "../../platform/bigInt";
import { MessageIds } from "../mtproto/clock/MessageIds";
import type { ServerClock } from "../mtproto/clock/ServerClock";
import { Acknowledgements } from "../mtproto/packet/Acknowledgements";
import { PacketCheck } from "../mtproto/packet/PacketCheck";
import type { TemporaryKey } from "./keys/TemporaryKey";
import type { WorkingKey } from "./keys/WorkingKey";

function newId(): bigint {
    return toNativeBigInt(generateRandomLong(true));
}

export class SessionState {
    id = newId();
    readonly ids: MessageIds;
    readonly check: PacketCheck;
    readonly acks = new Acknowledgements();
    key?: WorkingKey;
    temporary?: TemporaryKey;
    wasSequenceRefused = false;

    constructor(
        readonly clock: ServerClock,
        securityChecks = true
    ) {
        this.ids = new MessageIds(clock);
        this.check = new PacketCheck(clock, securityChecks);
    }

    reset() {
        this.id = newId();
        this.ids.reset();
        this.check.reset();
        this.acks.clear();
        this.key?.introduceAgain();
        this.wasSequenceRefused = false;
    }
}
