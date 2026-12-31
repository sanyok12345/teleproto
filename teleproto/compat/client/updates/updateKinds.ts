export { collectEntities, type EntityMap } from "../../../peers/entityMap";
export { isMessage } from "../../../messages/messageIds";
export { peerIdOf } from "../../../client/updates/delivery/peerIdOf";
export { nextRetryDelaySeconds } from "../../../client/updates/retryPauses";
export { channelIdOf, requestChannelId } from "../../../client/updates/state/channelIds";
export { hasQts, isChannelPtsUpdate, isCommonPtsUpdate, isSequenced, isStateful, type PtsUpdate } from "../../../client/updates/state/updateKinds";
export type { DeliveredUpdate, UpdateEnvelope } from "../../../client/updates/state/UpdateEnvelope";
export type { DispatchPayload } from "../../../client/updates/UpdateManager";
