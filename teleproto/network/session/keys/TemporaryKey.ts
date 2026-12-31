import type { AuthKey } from "../../../crypto/AuthKey";
import type { FutureSalt } from "../../mtproto/clock/SaltPool";
import type { KeyHome } from "./WorkingKey";

export class TemporaryKey implements KeyHome {
    isBound = false;

    constructor(
        readonly authKey: AuthKey,
        readonly expiresAt: number,
        public salts: readonly FutureSalt[]
    ) {}

    get authorized(): boolean {
        return this.isBound;
    }
}
