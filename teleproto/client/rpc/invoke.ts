import { Api } from "../../tl";
import * as errors from "../../errors";
import * as utils from "../../Utils";
import { unionId } from "../../Helpers";
import type { TelegramClient } from "../TelegramClient";
import { RequestState } from "../../network/mtproto/RequestState";
import { MTProtoSender } from "../../network";
import { AuthorizationLostError } from "../../network/session/Session";
import type { SessionLease } from "../../network/dc/SessionPool";
import { RpcCallControl } from "./RpcCallControl";
import { _resaveUploadedParts } from "../methods/uploads";
import { pause } from "../pause";
import { rememberSignedIn } from "../rememberSelf";
import { reCaptchaChallenge } from "./reCaptchaChallenge";
import { requestChannelId } from "../updates/updateKinds";

const RETRY_PAUSE_MS = 2000;
const NOT_CONNECTED = "Cannot send requests while disconnected. Please connect first.";

/**
 * Invokes a raw Telegram API request and returns the result.
 *
 * Handles automatic retry on transient errors (server errors, flood waits below
 * {@link TelegramClientParams.floodSleepThreshold}, DC migration, reCAPTCHA),
 * and caches any entities found in the response.
 *
 * @param client - The Telegram client instance.
 * @param request - The MTProto request to invoke.
 * @param dcId - Optional DC to send the request to (uses a borrowed sender).
 * @param otherSender - Optional explicit sender to use instead of the default.
 * @returns The response corresponding to the request type.
 * @throws {FloodWaitError} If the flood wait exceeds `floodSleepThreshold`.
 * @throws {Error} If the request fails after all retries.
 * @hidden
 */
interface InvokeAttempt {
    client: TelegramClient;
    request: Api.AnyRequest;
    state: RequestState;
    dcId?: number;
    sender: MTProtoSender;
    lease?: SessionLease;
    hasOwnSender: boolean;
    control: RpcCallControl;
    options: Api.ApiCallOptions;
    resavedPart?: number | "all";
}

type InvokeErrorPolicy = (e: any, ctx: InvokeAttempt) => Promise<boolean>;

function giveBack(leasing: Promise<SessionLease>): void {
    leasing.then((lease) => lease.release(), () => {});
}

async function leaseSender(ctx: InvokeAttempt, dcId: number): Promise<void> {
    const leasing = ctx.client._leaseSender(dcId);
    try {
        ctx.lease = await ctx.control.wait(leasing);
        ctx.sender = ctx.lease.sender;
    } catch (error) {
        giveBack(leasing);
        throw error;
    }
}

async function useDc(ctx: InvokeAttempt, dcId: number | undefined): Promise<void> {
    const { client, control } = ctx;
    ctx.lease?.release();
    ctx.lease = undefined;
    ctx.dcId = dcId === client.session.dcId ? undefined : dcId;
    if (ctx.dcId) return leaseSender(ctx, ctx.dcId);
    if (!client._sender) await control.wait(client._switching?.task);
    if (!client._sender) throw new Error(NOT_CONNECTED);
    ctx.sender = client._sender;
}

const lostAuthorization: InvokeErrorPolicy = async (e, ctx) => {
    const isLost = e instanceof AuthorizationLostError || (e.code === 401 && ctx.sender.userDisconnected);
    if (!isLost || !ctx.lease) return false;
    await useDc(ctx, ctx.dcId);
    return true;
};

const movedMain: InvokeErrorPolicy = async (e, ctx) => {
    const isCutOff = !ctx.hasOwnSender && !ctx.lease && ctx.sender !== ctx.client._sender;
    if (!isCutOff || e instanceof errors.RPCError) return false;
    await useDc(ctx, undefined);
    return true;
};

const otherDc: InvokeErrorPolicy = async (e, ctx) => {
    if (!(e instanceof errors.FileMigrateError || e instanceof errors.StatsMigrateError)) return false;
    ctx.client._log.info(`${ctx.request.className} belongs to data center ${e.newDc}`);
    await useDc(ctx, e.newDc);
    return true;
};

const telegramInternalErrors: InvokeErrorPolicy = async (e, ctx) => {
    if (
        !(
            e instanceof errors.ServerError ||
            e.errorMessage === "RPC_CALL_FAIL" ||
            e.errorMessage === "RPC_MCGET_FAIL"
        )
    ) {
        return false;
    }
    ctx.client._log.warn(
        `Telegram is having internal issues ${e.constructor.name}`
    );
    await pause(ctx.client, RETRY_PAUSE_MS, ctx.control.signal);
    return true;
};

const floodWait: InvokeErrorPolicy = async (e, ctx) => {
    if (
        !(
            e instanceof errors.FloodWaitError ||
            e instanceof errors.FloodTestPhoneWaitError
        )
    ) {
        return false;
    }
    if (e.seconds > (ctx.options.floodSleepThreshold ?? ctx.client.floodSleepThreshold)) {
        throw e;
    }
    ctx.client._log.info(
        `Sleeping for ${e.seconds}s on flood wait (Caused by ${ctx.request.className})`
    );
    await pause(ctx.client, e.seconds * 1000, ctx.control.signal);
    return true;
};

const dcMigration: InvokeErrorPolicy = async (e, ctx) => {
    if (
        !(
            e instanceof errors.PhoneMigrateError ||
            e instanceof errors.NetworkMigrateError ||
            e instanceof errors.UserMigrateError
        )
    ) {
        return false;
    }
    if (
        e instanceof errors.UserMigrateError &&
        (ctx.dcId !== undefined || ctx.sender !== ctx.client._sender) &&
        e.newDc === ctx.client.session.dcId
    ) {
        ctx.client._log.info(
            `Request must run on the home DC ${e.newDc}; rerouting to the main sender`
        );
        await useDc(ctx, undefined);
        return true;
    }
    ctx.client._log.info(`Migrating to data center ${e.newDc}`);
    const shouldRaise =
        e instanceof errors.PhoneMigrateError ||
        e instanceof errors.NetworkMigrateError;
    if (shouldRaise && (await ctx.control.wait(ctx.client.isUserAuthorized()))) {
        throw e;
    }
    ctx.control.check();
    await ctx.control.wait(ctx.client._switchDC(e.newDc));
    ctx.control.check();
    await useDc(ctx, ctx.dcId);
    return true;
};

function isMsgWait(e: unknown, { state }: InvokeAttempt): boolean {
    return e instanceof errors.MsgWaitError || (e instanceof errors.MsgWaitTimeoutError && !!state.after);
}

const msgWait: InvokeErrorPolicy = async (e, ctx) => {
    if (!isMsgWait(e, ctx)) return false;
    await ctx.control.wait(ctx.state.isReady());
    ctx.state.after = undefined;
    return true;
};

const reCaptcha: InvokeErrorPolicy = async (e, ctx) => {
    if (
        !(
            e.errorMessage &&
            e.errorMessage.startsWith("RECAPTCHA_CHECK_") &&
            ctx.client._reCaptchaCallback
        )
    ) {
        return false;
    }
    const challenge = reCaptchaChallenge(e);
    if (!challenge) {
        throw e;
    }
    const token = await ctx.control.wait(ctx.client._reCaptchaCallback(...challenge));
    ctx.control.check();
    const newRequest = new Api.InvokeWithReCaptcha({
        token: token,
        query: ctx.request,
    });
    await ctx.control.wait(newRequest.resolve(ctx.client, utils));
    ctx.control.check();
    ctx.state.request = newRequest;
    ctx.state.data = newRequest.getBytes();
    return true;
};

const missingFileParts: InvokeErrorPolicy = async (e, ctx) => {
    const all = e.errorMessage === "MD5_CHECKSUM_INVALID" || e.errorMessage === "FILE_PART_0_MISSING";
    const part = all ? "all" : e instanceof errors.FilePartMissingError ? e.value : undefined;
    if (part === undefined || part === ctx.resavedPart) return false;
    ctx.resavedPart = part;
    return ctx.control.wait(_resaveUploadedParts(ctx.client, ctx.request, part));
};

const INVOKE_ERROR_POLICIES: InvokeErrorPolicy[] = [
    lostAuthorization,
    movedMain,
    otherDc,
    msgWait,
    telegramInternalErrors,
    floodWait,
    dcMigration,
    reCaptcha,
    missingFileParts,
];

export async function invoke<R extends Api.AnyRequest>(
    client: TelegramClient,
    request: R,
    dcId?: number,
    otherSender?: MTProtoSender | SessionLease,
    options: Api.ApiCallOptions = {}
): Promise<R["__response"]> {
    if (request.classType !== "request") {
        throw new Error("You can only invoke MTProtoRequests");
    }
    const control = new RpcCallControl(options);
    const authorizationError = client.updates.authorizationError;
    const ctx: InvokeAttempt = {
        client, request, state: undefined!, sender: undefined!, hasOwnSender: otherSender !== undefined, control, options,
    };
    try {
        control.check();
        if (otherSender !== undefined) ctx.sender = otherSender instanceof MTProtoSender ? otherSender : otherSender.sender;
        else await useDc(ctx, dcId);
        control.check();
        if (ctx.sender.userDisconnected) throw new Error(NOT_CONNECTED);
        client._needConnection();
        await control.wait(client._connectedDeferred.promise);
        control.check();
        await control.wait(request.resolve(client, utils));
        control.check();
        client._lastRequest = Date.now();
        const state = new RequestState(request);
        ctx.state = state;
        const attempts = options.maxRetryCount === undefined ? client._requestRetries : options.maxRetryCount + 1;
        let attempt: number = 0;
        for (attempt = 0; attempt < attempts; attempt++) {
            control.check();
            ctx.sender.addStateToQueue(state);

            try {
                const result = await control.wait(state.promise);
                state.finished.resolve();
                try {
                    await client.session.processEntities(result);
                } catch (err) {
                    client._log.warn(`session.processEntities failed: ${err}`);
                }
                client._entityCache.add(result);

                if (!ctx.lease && !ctx.hasOwnSender) {
                    const isWrapped = result instanceof Api.auth.LoginTokenSuccess || result instanceof Api.auth.SentCodeSuccess;
                    const signedIn = isWrapped ? result.authorization : result;
                    if (signedIn instanceof Api.auth.Authorization && signedIn.user instanceof Api.User) {
                        rememberSignedIn(client, signedIn.user);
                    }
                    if (signedIn instanceof Api.auth.Authorization ||
                        (result instanceof Api.updates.State && authorizationError !== undefined &&
                            authorizationError === client.updates.authorizationError)) {
                        client.updates._resumeAuthorization();
                    }
                    const sub = (result as { SUBCLASS_OF_ID?: number })
                        ?.SUBCLASS_OF_ID;
                    if (sub === unionId("Updates")) {
                        client.updateManager.onUpdates(
                            result as Api.TypeUpdates,
                            true,
                            request
                        );
                    } else if (
                        sub === unionId("messages.AffectedMessages") ||
                        sub === unionId("messages.AffectedHistory") ||
                        sub === unionId("messages.AffectedFoundMessages")
                    ) {
                        const { pts, ptsCount } = result as { pts: number; ptsCount: number };
                        if (ptsCount > 0) client.updateManager.applyAffected(pts, ptsCount, requestChannelId(request));
                    }
                }

                return result;
            } catch (e: any) {
                control.check();
                if ((e instanceof errors.FloodWaitError || e instanceof errors.FloodTestPhoneWaitError) &&
                    client.updateManager.handleChannelFloodWait(request, e.seconds)) throw e;
                if (isMsgWait(e, ctx) && state.after) attempt--;
                if (attempt + 1 >= attempts) throw e;
                let recovered = false;
                for (const policy of INVOKE_ERROR_POLICIES) {
                    try {
                        recovered = await policy(e, ctx);
                    } catch (fatal) {
                        state.finished.resolve();
                        throw fatal;
                    }
                    if (recovered) break;
                }
                if (!recovered) {
                    state.finished.resolve();
                    throw e;
                }
            }
            state.resetPromise();
        }
        throw new Error(`Request was unsuccessful ${attempt} time(s)`);
    } finally {
        if (ctx.state) {
            if (control.aborted) ctx.sender.cancelRequest(ctx.state, control.signal.reason);
            ctx.state.finished.resolve();
        }
        ctx.lease?.release();
        control.dispose();
    }
}
