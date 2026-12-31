import { Raw } from "../../events/Raw";
import { base64url } from "../../extensions/base64url";
import { timers } from "../../platform";
import { Api } from "../../tl";
import type { ApiCredentials, QrCodeAuthParams } from "../methods/auth";
import type { TelegramClient } from "../TelegramClient";
import { untilAborted } from "../../extensions/untilAborted";
import { rememberSignedIn } from "../rememberSelf";
import { errorMessageOf } from "./failures";

const CODE_LIFETIME_MS = 30_000;
const RETRY_PAUSE_MS = 5_000;

function abortError(): Error {
    return Object.assign(new Error("QR login aborted"), { name: "AbortError" });
}

function selfIn(authorization: Api.auth.TypeAuthorization): Api.User | undefined {
    const user = authorization instanceof Api.auth.Authorization ? authorization.user : undefined;
    return user instanceof Api.User ? user : undefined;
}

export class QrCodeSignIn {
    private readonly abortSignal?: AbortSignal;
    private waiting = new AbortController();
    private isShown = false;

    constructor(
        private readonly client: TelegramClient,
        private readonly apiCredentials: ApiCredentials,
        private readonly authParams: QrCodeAuthParams
    ) {
        this.abortSignal = authParams.abortSignal;
    }

    async run(): Promise<Api.TypeUser> {
        const { client, apiCredentials, authParams } = this;
        if (this.abortSignal?.aborted) throw abortError();
        const event = new Raw({});
        const onUpdate = (update: Api.TypeUpdate) => {
            if (update instanceof Api.UpdateLoginToken) this.waiting.abort();
        };
        client.addEventHandler(onUpdate, event);
        const offDestroy = client.onDestroy(() => this.waiting.abort());
        try {
            for (;;) {
                const answer = await this.askForToken();
                if (!answer) return client.signInWithPassword(apiCredentials, authParams);
                if (answer instanceof Api.auth.LoginTokenSuccess && answer.authorization instanceof Api.auth.Authorization) {
                    return answer.authorization.user;
                }
                if (!(answer instanceof Api.auth.LoginToken)) {
                    throw new Error(`Received unknown result while scanning QR ${answer.className}`);
                }
                await this.show(answer);
            }
        } finally {
            this.waiting.abort();
            offDestroy();
            client.removeEventHandler(onUpdate, event);
        }
    }

    private async askForToken(): Promise<Api.auth.TypeLoginToken | undefined> {
        for (;;) {
            this.waiting = new AbortController();
            try {
                return await this.requestToken();
            } catch (error) {
                if (errorMessageOf(error) === "SESSION_PASSWORD_NEEDED") return undefined;
                if (this.isFinal(error)) throw error;
                await this.unlessAborted(this.pause(RETRY_PAUSE_MS));
            }
        }
    }

    private async requestToken(): Promise<Api.auth.TypeLoginToken> {
        const { client, apiCredentials } = this;
        const { apiId, apiHash } = apiCredentials;
        const request = new Api.auth.ExportLoginToken({ apiId: Number(apiId), apiHash, exceptIds: [] });
        const answer = await this.unlessAborted(client.invoke(request));
        return answer instanceof Api.auth.LoginTokenMigrateTo ? this.unlessAborted(this.importToken(answer)) : answer;
    }

    private async importToken({ dcId, token }: Api.auth.LoginTokenMigrateTo): Promise<Api.auth.TypeLoginToken> {
        const { client, abortSignal } = this;
        try {
            const answer = await client._network.askWithoutLogin(dcId, new Api.auth.ImportLoginToken({ token }), { abortSignal });
            const self = answer instanceof Api.auth.LoginTokenSuccess ? selfIn(answer.authorization) : undefined;
            if (self) await this.moveTo(dcId, self);
            return answer;
        } catch (error) {
            if (errorMessageOf(error) === "SESSION_PASSWORD_NEEDED") await client._switchDC(dcId);
            throw error;
        }
    }

    private async moveTo(dcId: number, self: Api.User) {
        const { client } = this;
        await client._switchDC(dcId);
        rememberSignedIn(client, self);
        client.updates._resumeAuthorization();
    }

    private async show({ token, expires }: Api.auth.LoginToken): Promise<void> {
        const { authParams } = this;
        this.isShown = true;
        if (this.waiting.signal.aborted) return;
        const url = `tg://login?token=${base64url(token)}`;
        const isOver = this.pause(CODE_LIFETIME_MS);
        await this.unlessAborted(Promise.race([authParams.qrCode!({ token, expires, url }), isOver]));
        await this.unlessAborted(isOver);
    }

    private isFinal(error: unknown): boolean {
        const { code = 0 } = error as { code?: number };
        const isRefused = code >= 400 && code < 500 && !errorMessageOf(error)?.startsWith("AUTH_TOKEN_");
        const isStopped = this.abortSignal?.aborted || !this.client._sender || this.client._sender.userDisconnected;
        return !this.isShown || isRefused || isStopped;
    }

    private pause(ms: number): Promise<void> {
        return timers.sleep(ms, { signal: this.waiting.signal }).catch(() => {});
    }

    private unlessAborted<T>(task: Promise<T>): Promise<T> {
        return untilAborted(task, this.abortSignal).catch((error) => {
            throw this.abortSignal?.aborted ? abortError() : error;
        });
    }
}
