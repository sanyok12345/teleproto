import { Api } from "../tl";

import { isTemporary } from "./isTemporary";
import { RPCError, ServerError } from "./RPCBaseErrors";
import { rpcErrorsDict, rpcErrorsRe, baseErrors } from "./RPCErrorList";

function knownError(message: string, request: Api.AnyRequest): RPCError | undefined {
    const Exact = rpcErrorsDict.get(message);
    if (Exact) return new Exact({ request });
    for (const [pattern, Numbered] of rpcErrorsRe) {
        const match = message.match(pattern);
        if (match) return new Numbered({ request, capture: match.length > 1 ? parseInt(match[1]) : null });
    }
    return undefined;
}

/**
 * Turns an error of Telegram into an instance of the class that stands for it.
 * @param rpcError the error as Telegram sent it
 * @param request the request that caused this error
 */
export function RPCMessageToError(rpcError: Api.RpcError, request: Api.AnyRequest): RPCError {
    const message = rpcError.errorMessage;
    const Base = baseErrors.get(Math.abs(rpcError.errorCode)) ?? RPCError;
    const error = knownError(message, request) ?? new Base(message, request, rpcError.errorCode);
    error.errorMessage = message;
    if (isTemporary(rpcError) || error instanceof ServerError) error.isTemporary = true;
    return error;
}

export * from "./Common";
export * from "./ProxyRejectedError";
export * from "./FileErrors";
export * from "./RPCBaseErrors";
export * from "./RPCErrorList";
export * from "./aliases";
export { match, handle, type ErrorHandlers } from "./match";
