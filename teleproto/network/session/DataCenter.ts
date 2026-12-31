import type { AuthKey } from "../../crypto/AuthKey";
import type { FindServerKey } from "../../crypto/RSA";
import type { SaltHome } from "../mtproto/clock/SaltPool";

export interface DataCenter extends SaltHome {
    readonly dcId: number;
    readonly authKey: AuthKey;
    authorized: boolean;
    readonly findServerKey?: FindServerKey;
}
