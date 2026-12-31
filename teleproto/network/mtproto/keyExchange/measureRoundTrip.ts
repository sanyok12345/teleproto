import { generateRandomBytes, readBigIntFromBuffer } from "../../../Helpers";
import { Api } from "../../../tl";
import type { Connection } from "../../connection/Connection";
import { PlainSender } from "./PlainSender";

const CHECK_MESSAGE_ID = 1;

export async function measureRoundTrip(connection: Connection): Promise<number> {
    const sender = new PlainSender(connection, undefined, CHECK_MESSAGE_ID);
    const ask = () => sender.ask(new Api.ReqPqMulti({ nonce: readBigIntFromBuffer(generateRandomBytes(16), false, true) }));
    await ask();
    const askedAt = performance.now();
    await ask();
    return performance.now() - askedAt;
}
