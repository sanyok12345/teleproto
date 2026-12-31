import { unionId } from "../../Helpers";
import { Api } from "../../tl";
import { learnSelf, rememberSignedIn } from "../rememberSelf";
import type { TelegramClient } from "../TelegramClient";
import { innerRequest, requestChannelId } from "../updates/state/channelIds";
import { updatesOf } from "../updates/state/updateKinds";

const UPDATES_ID = unionId("Updates");
const AFFECTED_IDS = new Set(["messages.AffectedMessages", "messages.AffectedHistory", "messages.AffectedFoundMessages"].map(unionId));

export async function rememberPeople(client: TelegramClient, answer: unknown): Promise<void> {
    try {
        await client.session.processEntities(answer);
    } catch (error) {
        client._log.warn(`session.processEntities failed: ${error}`);
    }
    client._entityCache.add(answer);
}

function acceptLogin(client: TelegramClient, answer: unknown, errorBefore?: Error) {
    const isWrapped = answer instanceof Api.auth.LoginTokenSuccess || answer instanceof Api.auth.SentCodeSuccess;
    const signIn = isWrapped ? answer.authorization : answer;
    const isSignIn = signIn instanceof Api.auth.Authorization;
    if (isSignIn && signIn.user instanceof Api.User) rememberSignedIn(client, signIn.user);
    learnSelf(client, answer);
    const isStillBlocked = errorBefore !== undefined && errorBefore === client.updates.authorizationError;
    if (isSignIn || (answer instanceof Api.updates.State && isStillBlocked)) client.updates._resumeAuthorization();
}

function acceptUpdates({ updateManager, _businessDcs }: TelegramClient, request: Api.AnyRequest, answer: unknown) {
    const kind = (answer as { SUBCLASS_OF_ID?: number } | undefined)?.SUBCLASS_OF_ID ?? 0;
    if (kind === UPDATES_ID) {
        _businessDcs.learnFrom(updatesOf(answer as Api.TypeUpdates));
        updateManager.onUpdates(answer as Api.TypeUpdates, true, request);
    } else if (AFFECTED_IDS.has(kind)) {
        const { pts, ptsCount } = answer as Api.messages.AffectedMessages;
        if (ptsCount > 0) updateManager.applyAffected(pts, ptsCount, requestChannelId(request));
    } else if (answer instanceof Api.updates.Difference || answer instanceof Api.updates.DifferenceSlice) {
        _businessDcs.learnFrom(answer.otherUpdates);
    }
}

export function acceptAnswer(client: TelegramClient, request: Api.AnyRequest, answer: unknown, authorizationError?: Error): void {
    const status = innerRequest(request);
    if (status instanceof Api.account.UpdateStatus) client._onlineStatus.set(!status.offline);
    acceptLogin(client, answer, authorizationError);
    acceptUpdates(client, request, answer);
}
