import type { Api } from "../tl/api";
import { getPeerId } from "./peerIds";

export type EntityMap = Map<string, Api.TypeUser | Api.TypeChat>;

export function collectEntities(users: Api.TypeUser[], chats: Api.TypeChat[]): EntityMap {
    const entities: EntityMap = new Map();
    for (const entity of [...users, ...chats]) {
        try {
            entities.set(getPeerId(entity), entity);
        } catch {}
    }
    return entities;
}
