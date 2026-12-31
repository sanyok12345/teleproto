import { FileMigrateError, UserMigrateError } from "../../../errors";
import { Api } from "../../../tl";
import type { Rule } from "../Call";

export const otherDc: Rule = (error, call) => {
    const { client, request } = call;
    const isOtherUser = error instanceof UserMigrateError && request instanceof Api.InvokeWithBusinessConnection;
    const isOtherFile = error instanceof FileMigrateError && !call.ownTarget;
    if (!isOtherUser && !isOtherFile) return false;
    client._log.info(`${request.className} belongs to data center ${error.newDc}`);
    if (isOtherUser) client._businessDcs.moved(request, error.newDc);
    call.ownTarget = undefined;
    call.dcId = error.newDc;
    return true;
};
