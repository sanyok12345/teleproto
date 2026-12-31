import type { TextEntity } from "../model";
import { isSplittable, isUserEntity, sortEntities } from "../rules";
import { splitEntities } from "./splitEntities";

const MAX_USER_ENTITIES = 100;

export function outgoingEntities(entities: readonly TextEntity[]): TextEntity[] {
    const user = entities.filter(isUserEntity);
    let left = MAX_USER_ENTITIES;
    const continuous = user.filter((entity) => !isSplittable(entity) && (entity.type === "customEmoji" || left-- > 0));
    const splittable = splitEntities(sortEntities(user.filter(isSplittable)), []);
    return [...continuous, ...splittable.slice(0, Math.max(0, left))];
}
