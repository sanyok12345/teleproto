import type { Logger } from "../../extensions/Logger";
import type { AuthKeyExchangeResult, AuthKeyParams } from "../../network/mtproto/keyExchange/exchangeSteps";
import { KeyExchange } from "../../network/mtproto/keyExchange/KeyExchange";
import type { PlainSender } from "../../network/mtproto/keyExchange/PlainSender";

export { isDhValueInRange } from "../../crypto/dhPrime";
export { checkDhParams } from "../../network/mtproto/keyExchange/exchangeCrypto";
export type { AuthKeyExchangeResult };

export interface TempKeyParams extends AuthKeyParams {
    expiresIn: number;
}

/** Agrees on a key with a server, as version 1.237 offered it. */
export function doAuthentication(sender: PlainSender, log: Logger, temp?: TempKeyParams): Promise<AuthKeyExchangeResult> {
    return new KeyExchange(log, temp).run(sender);
}
