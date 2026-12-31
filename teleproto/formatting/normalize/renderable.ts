import type { FormattedText, TextEntity } from "../model";
import { entityEnd, isUserEntity } from "../rules";
import { fixEntities, removeEmptyEntities } from "./nesting";

export function renderableEntities({ text, entities }: FormattedText): TextEntity[] {
    const inside = entities.filter((entity) => entity.offset >= 0 && entityEnd(entity) <= text.length && isUserEntity(entity));
    return fixEntities(removeEmptyEntities(inside));
}
