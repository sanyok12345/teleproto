import type { MTProtoSender } from "../../compat/network/MTProtoSender";
import type { RequestState } from "../../compat/network/RequestState";
import type { MTProtoSession } from "../../network/session/MTProtoSession";
import type { Api } from "../../tl";
import type { TelegramClient } from "../TelegramClient";
import type { Repeats } from "./Repeats";
import type { RpcCallControl } from "./RpcCallControl";
import type { Turn } from "./SendOrder";

export type RequestTarget = Pick<MTProtoSession, "addStateToQueue" | "cancelRequest">;

export interface Call {
    readonly client: TelegramClient;
    readonly request: Api.AnyRequest;
    readonly options: Api.ApiCallOptions;
    readonly control: RpcCallControl;
    readonly repeats: Repeats;
    readonly state: RequestState;
    readonly turn: Turn;
    readonly stops: number;
    main?: MTProtoSender;
    dcId?: number;
    ownTarget?: RequestTarget;
    target?: RequestTarget;
    resavedPart?: number | "all";
}

export type Rule = (error: any, call: Call) => boolean | Promise<boolean>;
