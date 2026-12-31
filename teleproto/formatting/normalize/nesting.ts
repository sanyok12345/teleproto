import type { TextEntity } from "../model";
import {
    BLOCKQUOTE_MASK,
    CONTINUOUS_MASK,
    SPLITTABLE_MASK,
    entityEnd,
    hasValidArgument,
    isBlockquote,
    isContinuous,
    isPre,
    isSplittable,
    sortEntities,
    splittableIndex,
    typeMask,
} from "../rules";
import { splitEntities } from "./splitEntities";

export { splitEntities } from "./splitEntities";

export function removeEmptyEntities(entities: readonly TextEntity[]): TextEntity[] {
    return entities.filter((entity) => entity.length > 0 && hasValidArgument(entity));
}

function areEntitiesValid(entities: readonly TextEntity[]): boolean {
    const endPos = [-1, -1, -1, -1, -1];
    const stack: TextEntity[] = [];
    let nestedMask = 0;
    for (const entity of entities) {
        while (stack.length && entity.offset >= entityEnd(stack[stack.length - 1])) {
            nestedMask -= typeMask(stack.pop()!);
        }
        if (stack.length) {
            const parent = stack[stack.length - 1];
            if (entityEnd(entity) > entityEnd(parent)) return false;
            if ((nestedMask & typeMask(entity)) !== 0) return false;
            if (isPre(parent)) return false;
            if (isPre(entity) && (nestedMask & ~BLOCKQUOTE_MASK) !== 0) return false;
            if ((isContinuous(entity) || isBlockquote(entity)) && (nestedMask & CONTINUOUS_MASK) !== 0) return false;
            if (isBlockquote(entity) && (nestedMask & BLOCKQUOTE_MASK) !== 0) return false;
            if ((nestedMask & SPLITTABLE_MASK) !== 0) return false;
        }
        if (isSplittable(entity)) {
            const index = splittableIndex(entity.type);
            if (endPos[index] >= entity.offset) return false;
            endPos[index] = entityEnd(entity);
        }
        stack.push(entity);
        nestedMask += typeMask(entity);
    }
    return true;
}

export function removeIntersectingEntities(entities: readonly TextEntity[]): TextEntity[] {
    let lastEnd = 0;
    return entities.filter((entity) => {
        if (entity.offset < lastEnd) return false;
        lastEnd = entityEnd(entity);
        return true;
    });
}

function removeEntitiesIntersectingBlockquote(entities: readonly TextEntity[], blockquotes: readonly TextEntity[]): TextEntity[] {
    if (!blockquotes.length) return [...entities];
    let current = 0;
    return entities.filter((entity) => {
        while (
            current < blockquotes.length &&
            (!isBlockquote(blockquotes[current]) || entityEnd(blockquotes[current]) <= entity.offset)
        ) {
            current++;
        }
        const blockquote = blockquotes[current];
        return !(
            blockquote &&
            (entityEnd(blockquote) < entityEnd(entity) ||
                (entity.offset < blockquote.offset && blockquote.offset < entityEnd(entity)))
        );
    });
}

function resplitEntities(splittable: readonly TextEntity[], entities: TextEntity[]): TextEntity[] {
    if (!splittable.length) return entities;
    const split = splitEntities(splittable, entities);
    return entities.length ? sortEntities([...entities, ...split]) : split;
}

function partition(entities: readonly TextEntity[]) {
    const continuous: TextEntity[] = [];
    const blockquotes: TextEntity[] = [];
    const splittable: TextEntity[] = [];
    for (const entity of entities) {
        if (isSplittable(entity)) splittable.push(entity);
        else if (isBlockquote(entity)) blockquotes.push(entity);
        else continuous.push(entity);
    }
    return { continuous, blockquotes, splittable };
}

export function fixEntities(input: readonly TextEntity[]): TextEntity[] {
    const entities = sortEntities([...input]);
    if (areEntitiesValid(entities)) return entities;
    const parts = partition(entities);
    let continuous = removeIntersectingEntities(parts.continuous);
    if (parts.blockquotes.length) {
        const blockquotes = removeIntersectingEntities(parts.blockquotes);
        continuous = sortEntities([...removeEntitiesIntersectingBlockquote(continuous, blockquotes), ...blockquotes]);
    }
    return resplitEntities(parts.splittable, continuous);
}

function mergeEntities(old: readonly TextEntity[], found: readonly TextEntity[]): TextEntity[] {
    if (!found.length) return [...old];
    if (!old.length) return [...found];
    const result: TextEntity[] = [];
    let current = 0;
    for (const entity of old) {
        while (current < found.length && entityEnd(found[current]) <= entity.offset) result.push(found[current++]);
        result.push(entity);
        while (current < found.length && found[current].offset < entityEnd(entity)) current++;
    }
    while (current < found.length) result.push(found[current++]);
    return result;
}

export function mergeFoundEntities(entities: readonly TextEntity[], found: readonly TextEntity[]): TextEntity[] {
    if (!found.length) return [...entities];
    const parts = partition(entities);
    let continuous = mergeEntities(parts.continuous, removeEntitiesIntersectingBlockquote(found, parts.blockquotes));
    if (parts.blockquotes.length) continuous = sortEntities([...continuous, ...parts.blockquotes]);
    return resplitEntities(parts.splittable, continuous);
}
