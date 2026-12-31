import { expect, test } from "vitest";
import { Api } from "../../teleproto";
import { RPCMessageToError, ServerError } from "../../teleproto/errors";

const errorFor = (errorCode: number, errorMessage: string) => RPCMessageToError(new Api.RpcError({ errorCode, errorMessage }), new Api.help.GetConfig());

test("the text of an unknown error stays as Telegram sent it", () => {
    expect(errorFor(400, "PRICE_$&_$$5_{2}").message).toBe("400: PRICE_$&_$$5_{2} (caused by help.GetConfig)");
});

test("an error says whether the same request may succeed a little later", () => {
    const passing = [[500, "INTERNAL"], [-503, "Timeout"], [-1, "UNKNOWN"], [0, ""], [10_000, "ODD"], [420, "FLOOD_WAIT_5"], [420, "ADDRESS_INVALID"], [400, "RPC_CALL_FAIL"]] as const;
    for (const [code, name] of passing) expect([name, errorFor(code, name).isTemporary]).toEqual([name, true]);
    const final = [
        [303, "FILE_MIGRATE_4"], [400, "PEER_ID_INVALID"], [401, "SESSION_EXPIRED"], [406, "AUTH_KEY_DUPLICATED"], [429, "TOO_MANY"], [501, "NOT_IMPLEMENTED"], [500, "RANDOM_ID_DUPLICATE"],
        [420, "SLOWMODE_WAIT_5"], [420, "STORY_SEND_FLOOD_WEEKLY_5"], [420, "PREMIUM_SUB_ACTIVE_UNTIL_5"], [420, "FROZEN_METHOD_INVALID"], [420, "FLOOD_WAIT_5_HOURS"],
    ] as const;
    for (const [code, name] of final) expect([name, "isTemporary" in errorFor(code, name)]).toEqual([name, false]);
});

test("a trouble of the server is one by its name as well, whatever code came with it", () => {
    expect(errorFor(400, "RPC_MCGET_FAIL")).toBeInstanceOf(ServerError);
});
