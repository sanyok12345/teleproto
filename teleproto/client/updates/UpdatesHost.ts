import type { Api } from "../../tl";
import type { TelegramClient } from "../TelegramClient";
import type { MessageBox } from "./state/MessageBox";
import type { UpdateEnvelope } from "./state/UpdateEnvelope";

export interface UpdatesHost {
    readonly client: TelegramClient;
    readonly box: MessageBox;
    generation(): number;
    isCurrent(generation: number): boolean;
    deliver(envelopes: UpdateEnvelope[]): void;
    saveState(): void;
    pump(): void;
}

export interface AccountHost extends UpdatesHost {
    ask<R extends Api.AnyRequest>(request: R): Promise<R["__response"]>;
    markActive(): void;
    startOver(): void;
}
