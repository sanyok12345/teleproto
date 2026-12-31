import type { EntityMap } from "../../../peers/entityMap";
import type { Api } from "../../../tl";
import type { UpdateGap } from "./UpdateGap";

export type DeliveredUpdate = Api.TypeUpdate | UpdateGap;

export interface UpdateEnvelope {
    update: DeliveredUpdate;
    peers: EntityMap;
    missed: boolean;
}

export interface ReceivedUpdate extends UpdateEnvelope {
    noDispatch: boolean;
}

export interface UpdateOrigin {
    noDispatch?: boolean;
    request?: unknown;
}
