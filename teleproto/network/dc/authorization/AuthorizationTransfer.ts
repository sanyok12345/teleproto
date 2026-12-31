import type { AuthKey } from "../../../crypto/AuthKey";
import { AuthKeyUnregisteredError, BadRequestError, DcIdInvalidError } from "../../../errors";
import { Api } from "../../../tl";
import type { DcState } from "../pool/DcState";
import type { PoolClient } from "../pool/PoolClient";

type Ask = <R extends Api.AnyRequest>(request: R) => Promise<R["__response"]>;

export class AuthorizationTransfer {
    constructor(
        private readonly client: PoolClient,
        private readonly askAt: (dcId: number) => Ask
    ) {}

    async ensure(dc: DcState): Promise<void> {
        const { session, _addresses } = this.client;
        if (dc.dcId === session.dcId) return this.waitForHomeKey(dc);
        if (!_addresses.isCdn(dc.dcId)) await dc.authorize(() => this.move(dc, this.askAt(dc.dcId)));
    }

    async move(dc: DcState, ask: Ask): Promise<void> {
        const { client } = this;
        for (let attempt = 1; ; attempt++) {
            try {
                client._log.info(`Exporting authorization for data center ${dc.dcId}`);
                const { id, bytes } = await client.invoke(new Api.auth.ExportAuthorization({ dcId: dc.dcId }));
                await ask(new Api.auth.ImportAuthorization({ id, bytes }));
                return await this.save(dc.dcId, dc.authKey);
            } catch (error) {
                if (error instanceof DcIdInvalidError) return;
                if (!(error instanceof BadRequestError) || attempt >= client._requestRetries) throw error;
            }
        }
    }

    renewAll() {
        const { session, _dcenters } = this.client;
        for (const dc of _dcenters.values()) {
            dc.authorized = dc.dcId === session.dcId;
            if (dc.authKey.getKey()) this.ensureSoon(dc);
        }
    }

    async forget(dc: DcState) {
        dc.unauthorize();
        dc.salts = [];
        await dc.authKey.setKey(undefined);
        await this.save(dc.dcId, undefined);
        this.ensureSoon(dc);
    }

    private async waitForHomeKey({ authKey }: DcState) {
        if (!authKey.getKey()) await this.client._connectedDeferred.promise;
        if (!authKey.getKey()) throw new AuthKeyUnregisteredError({ request: undefined });
    }

    private async save(dcId: number, key: AuthKey | undefined) {
        const { session, _log } = this.client;
        try {
            session.setAuthKey(key, dcId);
            await session.save();
        } catch (error) {
            _log.warn(`Failed to save the key of dc ${dcId}: ${error}`);
        }
    }

    private ensureSoon(dc: DcState) {
        this.ensure(dc).catch((error) => this.client._log.debug(`dc ${dc.dcId} is not authorized yet: ${error}`));
    }
}
