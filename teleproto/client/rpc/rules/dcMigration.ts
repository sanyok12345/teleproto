import { NetworkMigrateError, PhoneMigrateError, UserMigrateError } from "../../../errors";
import type { Call, Rule } from "../Call";
import { NOT_CONNECTED } from "../targets";

async function isSignedIn({ client, control }: Call): Promise<boolean> {
    if (client.updates.authorizationError) return false;
    if (client._selfInputPeer) return true;
    return client._dcenters.get(client.session.dcId).authorized && control.wait(client.isUserAuthorized());
}

export const dcMigration: Rule = async (error, call) => {
    const { client, control, stops } = call;
    const isNewcomer = error instanceof PhoneMigrateError || error instanceof NetworkMigrateError;
    if (!isNewcomer && !(error instanceof UserMigrateError)) return false;
    if (isNewcomer && (await isSignedIn(call))) return false;
    control.check();
    if (error.newDc === client.session.dcId && !client._switching) {
        client._log.info(`Request must run on the home DC ${error.newDc}; rerouting to the main sender`);
    } else {
        if (stops !== client._stops) throw new Error(NOT_CONNECTED);
        client._log.info(`Migrating to data center ${error.newDc}`);
        await control.wait(client._switchDC(error.newDc));
    }
    call.ownTarget = call.dcId = undefined;
    return true;
};
